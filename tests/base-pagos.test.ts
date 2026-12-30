import { afterEach, describe, expect, it, vi } from "vitest";
import {
  consultarEstado,
  emitirQr,
  iniciarCheckout,
  procesarEvento,
  type Dependencias,
} from "@/lib/checkout/servicio";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { MockQrProvider } from "@/lib/payments/mock";
import type { EventoPago, ProveedorPago } from "@/lib/payments/types";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

/** Una prueba por cada defecto de la base de pagos, contra el Odoo falso y proveedores simulados. */

const CLAVE = "clave-api-de-prueba-0123456789";
const REF = "S00012";
const registros = vi.spyOn(console, "warn").mockImplementation(() => {});
const errores = () => registros.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((r) => r.severity === "ERROR");
afterEach(() => registros.mockClear());

/** Proveedor de tarjeta simulado: otro medio, otro id. */
function tarjeta() {
  const pagos = new Map<string, EventoPago>();
  const cancel = vi.fn(async () => {});
  const p: ProveedorPago = {
    id: "tarjeta-falsa",
    medio: "card",
    getStatus: async (tx) => pagos.get(tx) ?? { transactionId: tx, orderRef: REF, status: "pending" },
    cancel,
  };
  return { p, pagos, cancel };
}

const pagado = (transactionId: string, extra: Partial<EventoPago> = {}): EventoPago => ({
  transactionId,
  orderRef: REF,
  status: "paid",
  amountBob: 69.6,
  requestedBob: 69.6,
  paidAt: "2026-12-30T12:00:00.000Z",
  ...extra,
});

function preparar(orden: Record<string, unknown> = {}, protocol: "json2" | "jsonrpc" = "json2") {
  const bd = bdEjemplo();
  bd["sale.order"].push({
    id: 12, name: REF, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"],
    reference: false, partner_id: [50, "Ana"], date_order: "2026-12-30 10:00:00", ...orden,
  });
  const fallas = new Set<string>();
  const falso = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE,
    EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.96",
  });
  const commerce = new OdooCommerceProvider(
    c,
    new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE, login: "api", protocol, fetchImpl: falso.fetchImpl }),
  );
  const payments = new MockQrProvider("s".repeat(40));
  const card = tarjeta();
  const d: Dependencias = {
    commerce,
    payments,
    proveedorPago: (id) => [payments, card.p].find((p) => p.id === id) ?? null,
    catalogo: () => commerce.loadCatalog(),
    envios: [],
    minutosQr: 30,
  };
  const so = bd["sale.order"][0];
  return {
    d, payments, card, so, fallas,
    orden: async () => (await commerce.getOrder(REF))!,
    notas: () => (bd["mail.message"] ?? []).map((m) => String(m.body)),
  };
}

describe("1. intento vigente de otro proveedor", () => {
  it("con la tarjeta ya pagada no emite un QR ni pisa la referencia", async () => {
    const t = preparar({ reference: "tarjeta-falsa:T1" });
    t.card.pagos.set("T1", pagado("T1"));
    await expect(emitirQr(t.d, await t.orden())).rejects.toMatchObject({ status: 409 });
    expect(t.so.reference).toBe("tarjeta-falsa:T1");
  });

  it("con la tarjeta pendiente la anula con su proveedor y emite el QR", async () => {
    const t = preparar({ reference: "tarjeta-falsa:T1" });
    const qr = await emitirQr(t.d, await t.orden());
    expect(t.card.cancel).toHaveBeenCalledWith("T1");
    expect(t.so.reference).toBe(`mock:${qr.transactionId}`);
  });

  it("si el proveedor de la orden no está configurado, no emite y lo registra", async () => {
    const t = preparar({ reference: "desconocido:T1" });
    await expect(emitirQr(t.d, await t.orden())).rejects.toMatchObject({ status: 409 });
    expect(t.so.reference).toBe("desconocido:T1");
    expect(errores()).toHaveLength(1);
    expect((await consultarEstado(t.d, REF)).pago).toBeNull();
  });

  it("confirma con el proveedor que nombra la orden, y la nota dice el medio", async () => {
    const t = preparar({ reference: "tarjeta-falsa:T1" });
    t.card.pagos.set("T1", pagado("T1"));
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
    expect(t.notas()).toHaveLength(1);
    expect(t.notas()[0]).toMatch(/^Pago con tarjeta confirmado \(tarjeta-falsa\) por Bs 69\.60/);
  });
});

describe("2. pago sobre una orden anulada", () => {
  it.each(["json2", "jsonrpc"] as const)("%s: queda registrado una sola vez y no reactiva la orden", async (protocol) => {
    const t = preparar({}, protocol);
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    t.so.state = "cancel";
    for (let i = 0; i < 2; i++) expect((await consultarEstado(t.d, REF)).orden.status).toBe("cancelled");
    const avisos = t.notas().filter((n) => n.startsWith("REVISAR"));
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatch(/orden anulada.*Bs 69\.60.*mock/i);
    expect(errores()).toHaveLength(1);
    expect(t.so.state).toBe("cancel");
  });

  it("también por aviso del proveedor", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const ev = await t.payments.simularPago(qr.transactionId);
    t.so.state = "cancel";
    expect(await procesarEvento(t.d, ev)).toBeNull();
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("si la orden se anula mientras se confirma, el pago también queda registrado", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    const original = t.payments.getStatus.bind(t.payments);
    t.payments.getStatus = async (tx) => {
      t.so.state = "cancel";
      return original(tx);
    };
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("cancelled");
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("no alerta por un pago que se confirmó antes de anular la orden", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    await consultarEstado(t.d, REF);
    t.so.state = "cancel";
    await consultarEstado(t.d, REF);
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(0);
  });

  it("una orden anulada se sigue mostrando aunque el proveedor no responda", async () => {
    const t = preparar({ reference: "mock:T1", state: "cancel" });
    t.payments.getStatus = async () => { throw new Error("sin conexión"); };
    expect(await consultarEstado(t.d, REF)).toMatchObject({ orden: { status: "cancelled" }, pago: null });
  });
});

describe("3. el monto cobrado debe ser el solicitado", () => {
  it.each([
    ["menor", { amountBob: 1 }],
    ["un centavo mayor", { amountBob: 69.61 }],
    ["cobrado sin informar", { amountBob: undefined }],
    ["solicitado sin informar", { requestedBob: undefined }],
  ])("monto %s: no confirma, lo registra y avisa que está en revisión", async (_, extra) => {
    const t = preparar({ reference: "tarjeta-falsa:T1" });
    t.card.pagos.set("T1", pagado("T1", extra));
    for (let i = 0; i < 2; i++) {
      await expect(consultarEstado(t.d, REF)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/revisi/) });
    }
    expect(t.so.state).toBe("draft");
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("por aviso no falla: responde sin confirmar para que el proveedor no reintente", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const ev = await t.payments.simularPago(qr.transactionId);
    t.payments.getStatus = async () => ({ ...ev, amountBob: 1 });
    expect(await procesarEvento(t.d, ev)).toBeNull();
    expect(t.so.state).toBe("draft");
  });

  it("ManejoQRSimple informa el monto solicitado junto con el cobrado", async () => {
    const ahora = Date.UTC(2026, 11, 30, 15);
    const falso = new ManejoQrFalso(() => ahora);
    const p = new ManejoQrProvider({
      baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, fetch: (u, i) => falso.fetch(u, i), reloj: () => ahora,
    });
    const { transactionId } = await p.createQr({ orderRef: REF, amountBob: 69.6, description: "x", expiresInMinutes: 30 });
    falso.pagar(transactionId);
    expect(await p.getStatus(transactionId)).toMatchObject({ status: "paid", amountBob: 69.6, requestedBob: 69.6 });
  });
});

describe("4. aviso de una transacción que no es la vigente", () => {
  it("un QR pagado tras confirmar la orden con tarjeta queda registrado", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    Object.assign(t.so, { reference: "tarjeta-falsa:T1", state: "sale" });
    const ev = await t.payments.simularPago(qr.transactionId);
    for (let i = 0; i < 2; i++) expect(await procesarEvento(t.d, ev)).toBeNull();
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
    expect(t.so.reference).toBe("tarjeta-falsa:T1");
  });

  it("sobre una orden pendiente se registra y no la confirma", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    t.so.reference = "tarjeta-falsa:T1";
    const ev = await t.payments.simularPago(qr.transactionId);
    expect(await procesarEvento(t.d, ev)).toBeNull();
    expect(t.so.state).toBe("draft");
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("si el proveedor no ratifica el pago, no registra nada", async () => {
    const t = preparar({ reference: "tarjeta-falsa:T1" });
    const qr = await t.payments.createQr({ orderRef: REF, amountBob: 69.6, description: "x", expiresInMinutes: 30 });
    expect(await procesarEvento(t.d, pagado(qr.transactionId))).toBeNull();
    expect(t.notas()).toHaveLength(0);
  });

  it("una orden confirmada a mano registra el pago que llega después", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    t.so.state = "sale";
    const ev = await t.payments.simularPago(qr.transactionId);
    await procesarEvento(t.d, ev);
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("el aviso repetido del pago que confirmó la orden no agrega notas", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const ev = await t.payments.simularPago(qr.transactionId);
    expect((await procesarEvento(t.d, ev))?.orden.status).toBe("paid");
    const antes = t.notas().length;
    expect((await procesarEvento(t.d, ev))?.orden.status).toBe("paid");
    expect(t.notas()).toHaveLength(antes);
  });

  it("un pago ratificado de una orden que no existe queda en el registro", async () => {
    const t = preparar();
    const qr = await t.payments.createQr({ orderRef: "S99999", amountBob: 1, description: "x", expiresInMinutes: 30 });
    expect(await procesarEvento(t.d, await t.payments.simularPago(qr.transactionId))).toBeNull();
    expect(errores()).toHaveLength(1);
  });
});

describe("5. el registro es obligatorio", () => {
  it("si Odoo no guarda la nota, el aviso falla y el reintento la guarda", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const ev = await t.payments.simularPago(qr.transactionId);
    t.so.state = "cancel";
    t.fallas.add("sale.order.message_post");
    await expect(procesarEvento(t.d, ev)).rejects.toThrow();
    await expect(consultarEstado(t.d, REF)).rejects.toThrow();
    t.fallas.clear();
    await procesarEvento(t.d, ev);
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("si no puede comprobar si ya estaba registrado, lo registra igual", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const ev = await t.payments.simularPago(qr.transactionId);
    t.so.state = "cancel";
    t.fallas.add("mail.message.search_read");
    await procesarEvento(t.d, ev);
    expect(t.notas().filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("una transacción cuyo id empieza igual que otra se registra aparte", async () => {
    const t = preparar({ state: "cancel" });
    for (const tx of ["T1", "T10", "T1"]) {
      await t.d.commerce.recordUnmatchedPayment(REF, { provider: "x", transactionId: tx, reason: "orden_anulada" });
    }
    expect(t.notas()).toHaveLength(2);
  });

  it("que falle la nota de un pago confirmado no impide confirmar, pero queda como ERROR", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    t.fallas.add("sale.order.message_post");
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
    expect(errores()).toHaveLength(1);
  });

  it("las notas del QR conservan su texto", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    await consultarEstado(t.d, REF);
    expect(t.notas()[0]).toMatch(/^QR emitido \(mock\) por Bs 69\.60 — tipo de cambio 6\.96/);
    expect(t.notas()[1]).toMatch(/^Pago QR confirmado \(mock\) por Bs 69\.60 — transacción /);
  });

  it("en modo semilla se registra una sola vez y exige que la orden exista", async () => {
    const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
    const payments = new MockQrProvider("s".repeat(40));
    const d: Dependencias = {
      commerce, payments, proveedorPago: (id) => (id === payments.id ? payments : null),
      catalogo: () => commerce.loadCatalog(), envios: [{ id: "recojo", label: "Recojo", priceUsd: 0 }], minutosQr: 30,
    };
    const { orden } = await iniciarCheckout(d, {
      items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
      shippingId: "recojo", customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" }, acceptTerms: true,
    });
    const pago = { provider: "mock", transactionId: "OTRA", reason: "no_vigente" as const };
    expect(await commerce.recordUnmatchedPayment(orden.ref, pago)).toBe(true);
    expect(await commerce.recordUnmatchedPayment(orden.ref, pago)).toBe(false);
    await expect(commerce.recordUnmatchedPayment("NO", pago)).rejects.toThrow();
  });
});
