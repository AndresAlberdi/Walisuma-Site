import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { consultarEstado, emitirQr, iniciarCheckout, iniciarTarjeta, type Dependencias } from "@/lib/checkout/servicio";
import { LibelulaClient } from "@/lib/payments/libelula";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import { LibelulaFalso } from "./libelula-falso";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

/**
 * El comprador pide otro cobro (un QR nuevo o la tarjeta) con el QR anterior vencido. ManejoQRSimple
 * vuelve a consultar al banco al anularlo: puede descubrir un pago tardío, o el banco puede no responder.
 */

const lineas: string[] = [];
const alertas = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => "alerta" in r);

beforeEach(() => {
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
});
afterEach(() => {
  lineas.length = 0;
  vi.restoreAllMocks();
});

const BANCO_CAIDO = { status: 503, codigo: "SERVICIO_NO_DISPONIBLE" };

async function preparar(estado = "VENCIDO") {
  const mqs = new ManejoQrFalso();
  const libelula = new LibelulaFalso("llave-ficticia");
  /** Se ejecuta justo después de responder cada intento de anular. */
  let trasAnular = () => {};
  const payments = new ManejoQrProvider({
    baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, maxEmisionesPorHora: 10_000,
    fetch: async (u, i) => {
      const r = await mqs.fetch(u, i);
      if (String(u).endsWith("/anular")) trasAnular();
      return r;
    },
  });
  const tarjeta = new LibelulaClient({ appkey: "llave-ficticia", secretoAviso: "secreto-ficticio-de-pruebas-0123456789", ambiente: "staging", fetch: libelula.fetch });
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const d: Dependencias = {
    commerce, payments,
    proveedorPago: (id) => [payments, tarjeta].find((p) => p.id === id) ?? null,
    tarjeta: { proveedor: tarjeta, siteUrl: "https://staging.walisuma.test" },
    catalogo: () => commerce.loadCatalog(), envios: [{ id: "la-paz", label: "Envío La Paz", priceUsd: 5 }], minutosQr: 30,
  };
  const { orden: { ref }, qr } = await iniciarCheckout(d, {
    items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
    shippingId: "la-paz",
    customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
    acceptTerms: true,
  });
  const cobro = mqs.cobros.get(qr.transactionId)!;
  cobro.estado = estado;
  lineas.length = 0;
  const orden = async () => (await commerce.getOrder(ref))!;
  return {
    d, mqs, ref, cobro, tx: qr.transactionId, orden,
    anotados: vi.spyOn(commerce, "recordUnmatchedPayment"),
    alAnular: (f: () => void) => void (trasAnular = f),
    /** Cobros nuevos entregados por cualquiera de los dos medios. */
    nuevos: () => mqs.cobros.size - 1 + libelula.deudas.size,
  };
}
type Prueba = Awaited<ReturnType<typeof preparar>>;

describe.each([
  ["otro QR", async (t: Prueba) => void (await emitirQr(t.d, await t.orden()))],
  ["la tarjeta", async (t: Prueba) => void (await iniciarTarjeta(t.d, await t.orden()))],
])("con el QR vencido, el comprador pide %s", (_, pedir) => {
  it("sin pago: lo recibe, sin alertas", async () => {
    const t = await preparar();
    await pedir(t);
    expect(t.cobro.estado).toBe("ANULADO");
    expect(t.nuevos()).toBe(1);
    expect(alertas()).toEqual([]);
  });

  it("pagado tarde: no lo recibe, y el pago queda anotado y avisado sin esperar otra consulta", async () => {
    const t = await preparar();
    t.mqs.pagosTardios.add(t.tx);
    await expect(pedir(t)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("No vuelva a pagar") });
    expect(t.nuevos()).toBe(0);
    expect(t.anotados).toHaveBeenCalledTimes(1);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", ref: t.ref, proveedor: "manejoqr", tx: t.tx }]);
    // Insistir no lo duplica ni entrega otro cobro.
    await expect(pedir(t)).rejects.toMatchObject({ status: 409 });
    expect(await consultarEstado(t.d, t.ref)).toMatchObject({ enRevision: true });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toHaveLength(1);
  });

  it("el banco no responde: lo recibe, y avisa una vez con la transacción vieja", async () => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    await pedir(t);
    expect(t.nuevos()).toBe(1);
    expect((await t.orden()).paymentReference).not.toBe(`manejoqr:${t.tx}`);
    expect(alertas()).toMatchObject([{ alerta: "cobro_por_verificar", motivo: "vencido_sin_verificar", ref: t.ref, proveedor: "manejoqr", tx: t.tx }]);
  });

  it("el banco no responde y la relectura tampoco: falla con el error de siempre", async () => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    t.alAnular(() => (t.mqs.falla = "red"));
    await expect(pedir(t)).rejects.toMatchObject({ status: 503, codigo: "SERVICIO_NO_DISPONIBLE" });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toEqual([]);
  });

  it.each(["PAGO_DETECTADO", "QR_ACTIVO"])("la anulación falla y el cobro ya no figura vencido (%s): no lo recibe", async (estado) => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    t.alAnular(() => (t.cobro.estado = estado));
    await expect(pedir(t)).rejects.toMatchObject({ status: 503 });
    expect(t.nuevos()).toBe(0);
  });

  it("la anulación falla y el pago aparece en la relectura: lo anota y no entrega otro", async () => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    t.alAnular(() => (t.cobro.estado = "EN_REVISION"));
    await expect(pedir(t)).rejects.toMatchObject({ status: 409 });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", tx: t.tx }]);
  });

  it("la respuesta se pierde pero sí quedó anulado: lo recibe, sin alertas", async () => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    t.alAnular(() => (t.cobro.estado = "ANULADO"));
    await pedir(t);
    expect(t.nuevos()).toBe(1);
    expect(alertas()).toEqual([]);
  });

  it.each(["CONFLICTO", "PAGADO_NO_SE_ANULA", "PAGO_TARDIO_EN_REVISION"])("un 409 (%s) nunca entrega otro cobro, aunque la relectura no muestre dinero", async (codigo) => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, { status: 409, codigo });
    await expect(pedir(t)).rejects.toMatchObject({ status: 409, codigo });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toEqual([]);
  });

  it("si el QR todavía no había vencido, una falla no deja seguir, aunque venza en ese momento", async () => {
    const t = await preparar("QR_ACTIVO");
    t.cobro.venceEn = new Date(Date.now() + 60_000).toISOString(); // le queda muy poco: se reemplaza
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    t.alAnular(() => (t.cobro.estado = "VENCIDO"));
    await expect(pedir(t)).rejects.toMatchObject({ status: 503 });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toEqual([]);
  });

  it.each([400, 401, 429])("un rechazo %i al anular no es un banco que no responde: no entrega otro cobro", async (status) => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, { status, codigo: "RECHAZO" });
    await expect(pedir(t)).rejects.toMatchObject({ status: 503 });
    expect(t.nuevos()).toBe(0);
    expect(alertas()).toEqual([]);
  });

  it.each(["se puede leer", "tampoco se puede leer"])("el cobro nuevo se guarda pero la respuesta se pierde, y la orden %s: avisa igual", async (caso) => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    const guardar = t.d.commerce.attachPayment.bind(t.d.commerce);
    vi.spyOn(t.d.commerce, "attachPayment").mockImplementationOnce(async (...a) => {
      await guardar(...a);
      if (caso !== "se puede leer") vi.spyOn(t.d.commerce, "getOrder").mockRejectedValueOnce(new Error("Odoo no responde"));
      throw new Error("Odoo no respondió a tiempo");
    });
    await expect(pedir(t)).rejects.toThrow("Odoo no respondió a tiempo");
    expect(alertas()).toMatchObject([{ motivo: "vencido_sin_verificar", tx: t.tx }]);
    // El siguiente intento ya parte del cobro nuevo: no repite la alerta.
    await pedir(t);
    expect(alertas()).toHaveLength(1);
  });

  it("si el cobro nuevo no llega a guardarse, no avisa: el comprador no lo recibió", async () => {
    const t = await preparar();
    t.mqs.anulacionFalla.set(t.tx, BANCO_CAIDO);
    vi.spyOn(t.d.commerce, "attachPayment").mockRejectedValueOnce(new Error("Odoo no responde"));
    await expect(pedir(t)).rejects.toThrow("Odoo no responde");
    expect(alertas()).toEqual([]);
  });
});
