import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitirQr, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import type { ProveedorPago } from "@/lib/payments/types";
import { ejecutarTareaDiaria } from "@/lib/tareas/diaria";
import { corteLimpieza, limpiarPedidos } from "@/lib/tareas/limpieza";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Limpieza de pedidos sin pagar, con Odoo y ManejoQRSimple simulados: nada sale a la red. */

const CLAVE = "clave-api-de-prueba-0123456789";
// Miércoles 30/12/2026, 06:30 en La Paz.
const AHORA = new Date("2026-12-30T10:30:00Z");
const VIEJO = "2026-12-28 15:00:00";
const NOTA_COMPRA = "<p>Datos de esta compra — teléfono: +591 70000000</p>";

const lineas: string[] = [];
const registros = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const alertas = () => registros().filter((r) => "alerta" in r);
const resumen = () => registros().find((r) => r.message === "Limpieza de pedidos terminada");

beforeEach(() => {
  vi.useFakeTimers({ now: AHORA, toFake: ["Date"] });
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
});
afterEach(() => {
  lineas.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Gancho = (metodo: string, ids: number[]) => void | Promise<void>;

function preparar(protocol: "json2" | "jsonrpc" = "json2") {
  const bd = bdEjemplo();
  bd["sale.order"] = [];
  bd["mail.message"] = [];
  const fallas = new Set<string>();
  const antes: Gancho[] = [];
  const despues: Gancho[] = [];
  const falso = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const fetchImpl = (async (u: string, i: RequestInit) => {
    const b = JSON.parse(String(i.body));
    const [metodo, ids] = protocol === "json2" ? [String(u).split("/").pop()!, b.ids] : [b.params.args[4], b.params.args[5]?.[0]];
    for (const g of antes) await g(metodo, ids);
    const r = await falso.fetchImpl(u, i);
    for (const g of despues) await g(metodo, ids);
    return r;
  }) as typeof fetch;
  const c = construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE, EXCHANGE_RATE_SOURCE: "fixed" });
  const commerce = new OdooCommerceProvider(c, new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE, login: "api", protocol, fetchImpl }));
  const mqs = new ManejoQrFalso();
  const payments = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, maxEmisionesPorHora: 500, fetch: mqs.fetch });
  const d: Dependencias = { commerce, payments, catalogo: () => commerce.loadCatalog(), envios: [], minutosQr: 30 };

  let ultimo = 10;
  /** Pedido web de hace dos días, sin cobro. */
  const pedido = (extra: Record<string, unknown> = {}, nota: string | null = NOTA_COMPRA) => {
    const id = ++ultimo;
    const o = {
      id, name: `S${String(id).padStart(5, "0")}`, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"],
      reference: false as string | false, partner_id: [50, "Ana"], date_order: VIEJO, write_date: VIEJO, ...extra,
    };
    bd["sale.order"].push(o);
    if (nota) bd["mail.message"].push({ id: 5000 + id, model: "sale.order", res_id: id, body: nota });
    return o;
  };
  /** El mismo pedido con un QR emitido por el flujo real. */
  const conQr = async (extra: Record<string, unknown> = {}) => {
    const o = pedido(extra);
    const qr = await emitirQr(d, (await commerce.getOrder(o.name))!);
    return { o, tx: qr.transactionId };
  };
  const notas = (id: number) => bd["mail.message"].filter((m) => m.res_id === id).map((m) => String(m.body));
  const limpiar = async (restante = () => 45_000) => {
    falso.llamadas.length = 0;
    mqs.pedidos.length = 0;
    await limpiarPedidos(d, restante);
    return resumen()!;
  };
  const metodos = () => falso.llamadas.map((l) => l.method);
  return { bd, d, commerce, mqs, fallas, antes, despues, pedido, conQr, notas, limpiar, metodos };
}

describe("plazo", () => {
  it.each([
    // Emitido el lunes 28 a las 23:50 de La Paz: vence el martes; se anula desde el miércoles a las 06:00.
    ["2026-12-29T03:50:00Z", "2026-12-30T09:59:59Z", false],
    ["2026-12-29T03:50:00Z", "2026-12-30T10:00:00Z", true],
    // Emitido el martes a las 10:00: se anula desde el miércoles a las 06:00.
    ["2026-12-29T14:00:00Z", "2026-12-30T09:59:59Z", false],
    ["2026-12-29T14:00:00Z", "2026-12-30T10:00:00Z", true],
    // Vence justo a medianoche: ya es del día siguiente.
    ["2026-12-29T03:00:00Z", "2026-12-29T10:00:00Z", false],
    ["2026-12-29T02:59:59Z", "2026-12-29T10:00:00Z", true],
  ])("último cambio %s, ahora %s → %s", (cambio, ahora, cumplido) => {
    expect(new Date(cambio) <= corteLimpieza(new Date(ahora), 30)).toBe(cumplido);
  });

  it("cuenta la vigencia en horas enteras, como ManejoQRSimple", () => {
    const t = (min: number) => corteLimpieza(AHORA, min).getTime();
    expect(t(5)).toBe(t(60));
    expect(t(60) - t(61)).toBe(3_600_000);
  });

  it("no mira pedidos recientes, confirmados, anulados ni de otro origen", async () => {
    const t = preparar();
    t.pedido({ write_date: "2026-12-30 03:30:00" });
    t.pedido({ state: "sale" });
    t.pedido({ state: "cancel" });
    t.pedido({ origin: "S00001" });
    expect(await t.limpiar()).toEqual({ severity: "INFO", message: "Limpieza de pedidos terminada", pendientes: 0 });
    expect(t.metodos()).toEqual(["search_read"]);
  });
});

describe.each(["json2", "jsonrpc"] as const)("qué anula (%s)", (protocolo) => {
  it("un QR sin pagar: anula el QR, después el pedido, y deja una nota", async () => {
    const t = preparar(protocolo);
    const { o, tx } = await t.conQr();
    expect(await t.limpiar()).toMatchObject({ anulados: 1, pendientes: 0 });
    expect(o.state).toBe("cancel");
    expect(t.mqs.cobros.get(tx)!.estado).toBe("ANULADO");
    expect(t.notas(o.id).at(-1)).toMatch(/^Pedido anulado por la limpieza diaria/);
    expect(t.metodos()).not.toContain("unlink");
    expect(alertas()).toEqual([]);
  });

  it("un pedido sin cobro y uno enviado como cotización", async () => {
    const t = preparar(protocolo);
    const [a, b] = [t.pedido(), t.pedido({ state: "sent" })];
    expect(await t.limpiar()).toMatchObject({ anulados: 2 });
    expect([a.state, b.state]).toEqual(["cancel", "cancel"]);
    expect(t.mqs.pedidos).toEqual([]);
  });

  it("repetirla no cambia nada", async () => {
    const t = preparar(protocolo);
    const { o } = await t.conQr();
    await t.limpiar();
    const notas = t.notas(o.id).length;
    lineas.length = 0;
    expect(await t.limpiar()).not.toHaveProperty("anulados");
    expect(t.notas(o.id)).toHaveLength(notas);
  });
});

describe("qué no toca", () => {
  it("un QR pagado cuyo aviso se perdió: lo confirma", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.mqs.pagar(tx);
    expect(await t.limpiar()).toMatchObject({ confirmados: 1 });
    expect(o.state).toBe("sale");
    expect(t.metodos()).not.toContain("action_cancel");
  });

  it("un pago por otro monto: lo anota, avisa y no anula, ni ese día ni el siguiente", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.mqs.pagar(tx);
    t.mqs.cobros.get(tx)!.pago!.monto = "1.00";
    expect(await t.limpiar()).toMatchObject({ por_revisar: 1 });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "monto_distinto", ref: o.name })]);
    lineas.length = 0;
    expect(await t.limpiar()).toMatchObject({ por_revisar: 1 });
    expect(t.mqs.pedidos).toEqual([]);
    expect(o.state).toBe("draft");
  });

  it.each(["EN_REVISION", "PAGO_DETECTADO"])("un cobro en %s", async (estado) => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.mqs.cobros.get(tx)!.estado = estado;
    const r = await t.limpiar();
    expect(r).not.toHaveProperty("anulados");
    expect(o.state).toBe("draft");
  });

  it("un pedido cuyo proveedor no responde; sigue con los demás", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    const otro = t.pedido();
    t.mqs.falla = "red";
    expect(await t.limpiar()).toMatchObject({ con_error: 1, anulados: 1 });
    expect([o.state, otro.state]).toEqual(["draft", "cancel"]);
  });

  it("un QR que el proveedor no deja anular, o que sigue vigente después de anularlo", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.mqs.anulacionFalla.set(tx, { status: 409, codigo: "EN_REVISION" });
    expect(await t.limpiar()).toMatchObject({ con_error: 1 });
    t.d.payments.cancel = async () => {};
    lineas.length = 0;
    expect(await t.limpiar()).toMatchObject({ cobro_vigente: 1 });
    expect(o.state).toBe("draft");
  });

  it("un cobro vigente de tarjeta, sin consultarlo ni anularlo", async () => {
    const t = preparar();
    const o = t.pedido();
    const tarjeta = { id: "libelula", medio: "card", getStatus: vi.fn(), cancel: vi.fn() } satisfies ProveedorPago;
    t.d.proveedorPago = (id) => (id === "libelula" ? tarjeta : null);
    await t.commerce.attachPayment(o.name, { provider: "libelula", medio: "card", transactionId: "T1", amountBob: 1, rate: 6.96 });
    expect(await t.limpiar()).toMatchObject({ tarjeta: 1 });
    expect(tarjeta.getStatus).not.toHaveBeenCalled();
    expect(tarjeta.cancel).not.toHaveBeenCalled();
    expect(o.state).toBe("draft");
  });

  it("un pedido que pasó de tarjeta a QR: su enlace puede seguir pagable", async () => {
    const t = preparar();
    const o = t.pedido();
    await t.commerce.attachPayment(o.name, { provider: "libelula", medio: "card", transactionId: "T1", amountBob: 1, rate: 6.96 });
    o.reference = false; // la tarjeta ya no es el cobro vigente
    await emitirQr(t.d, (await t.commerce.getOrder(o.name))!);
    expect(String(o.reference)).toMatch(/^manejoqr:/);
    expect(await t.limpiar()).toMatchObject({ tarjeta: 1 });
    expect(o.state).toBe("draft");
  });

  it.each([
    ["texto plano", (t: string) => t],
    ["dentro de varias etiquetas", (t: string) => `<div class="o_note">\n <p>${t}</p></div>`],
  ])("reconoce las notas en %s", async (_, formato) => {
    const t = preparar();
    const { o } = await t.conQr();
    const tarjeta = t.pedido({}, "Cobro con tarjeta emitido (libelula) por Bs 1.00 — transacción T1");
    for (const m of t.bd["mail.message"]) m.body = formato(String(m.body).replace(/^<p>|<\/p>$/g, ""));
    expect(await t.limpiar()).toMatchObject({ anulados: 1, tarjeta: 1 });
    expect([o.state, tarjeta.state]).toEqual(["cancel", "draft"]);
  });

  it("sin su nota no hay cobro con tarjeta: el comprador no recibe el enlace", async () => {
    const t = preparar();
    const o = t.pedido();
    t.fallas.add("sale.order.message_post");
    await expect(t.commerce.attachPayment(o.name, { provider: "libelula", medio: "card", transactionId: "T1", amountBob: 1, rate: 6.96 })).rejects.toThrow();
    expect(o.reference).toBe(false);
  });

  it.each([
    ["sin ninguna nota visible", "manejoqr:T1", null],
    ["con la nota de otro QR", "manejoqr:T1", "<p>QR emitido (manejoqr) por Bs 1.00 — tipo de cambio 6.96 — transacción T12</p>"],
    ["sin cobro y sin notas", false, null],
    ["sin referencia, pero con un QR emitido", false, "<p>QR emitido (manejoqr) por Bs 1.00 — tipo de cambio 6.96 — transacción T1</p>"],
    ["con una nota de QR que no se entiende", "manejoqr:T1", "<p>QR emitido por otra versión</p>"],
  ])("un pedido %s: no se puede saber qué cobros tuvo", async (_, reference, nota) => {
    const t = preparar();
    const o = t.pedido({ reference }, nota);
    if (nota) t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body: NOTA_COMPRA });
    expect(await t.limpiar()).toMatchObject({ sin_rastro: 1 });
    expect(o.state).toBe("draft");
  });

  it.each(["<p>REVISAR: monto distinto [revisar:manejoqr:T1]</p>", "<div>\n<p>REVISAR: <b>otro monto</b> [revisar:manejoqr:T1]</p></div>", "<p>Pago con tarjeta confirmado [pago:x:T1]</p>", "<p>Pago QR confirmado (manejoqr) — transacción T1 — x</p>"])(
    "un pedido con un pago anotado: %s",
    async (nota) => {
      const t = preparar();
      const o = t.pedido({}, nota);
      expect(await t.limpiar()).toMatchObject({ por_revisar: 1 });
      expect(o.state).toBe("draft");
    },
  );

  it("un cobro de un proveedor no configurado", async () => {
    const t = preparar();
    const o = t.pedido({ reference: "otro:T1" }, "<p>QR emitido (otro) por Bs 1.00 — transacción T1</p>");
    expect(await t.limpiar()).toMatchObject({ sin_proveedor: 1 });
    expect(o.state).toBe("draft");
  });

  it("un documento escrito por el comprador no evita la limpieza", async () => {
    const t = preparar();
    const o = t.pedido({}, "<p>Datos de esta compra — teléfono: 70000000 — documento: Cobro con tarjeta emitido</p>");
    await t.limpiar();
    expect(o.state).toBe("cancel");
  });

  it("una orden bloqueada en Odoo", async () => {
    const t = preparar();
    const o = t.pedido({ locked: true });
    expect(await t.limpiar()).toMatchObject({ rechazados: 1 });
    expect(o.state).toBe("draft");
    expect(t.notas(o.id)).toEqual([NOTA_COMPRA]);
    expect(alertas()).toEqual([]);
  });

  it("una versión de Odoo que responde bien pero no anula", async () => {
    const t = preparar();
    const o = t.pedido({ state: "sent" });
    t.despues.push((m) => void (m === "action_cancel" && (o.state = "sent")));
    expect(await t.limpiar()).toMatchObject({ rechazados: 1 });
    expect(t.notas(o.id)).toEqual([NOTA_COMPRA]);
  });
});

describe("otros QR del mismo pedido", () => {
  const conDosQr = async () => {
    const t = preparar();
    const { o, tx: anterior } = await t.conQr();
    // Vencido, para que el segundo pedido de QR emita otro en vez de entregar el mismo.
    t.mqs.cobros.get(anterior)!.estado = "VENCIDO";
    const { transactionId: vigente } = await emitirQr(t.d, (await t.commerce.getOrder(o.name))!);
    // Dos emisiones simultáneas pueden dejar vivo el que no quedó vigente.
    t.mqs.cobros.get(anterior)!.estado = "QR_ACTIVO";
    return { t, o, anterior, vigente };
  };

  it("los anula todos antes que el pedido", async () => {
    const { t, o, anterior, vigente } = await conDosQr();
    expect(await t.limpiar()).toMatchObject({ anulados: 1 });
    expect([anterior, vigente].map((tx) => t.mqs.cobros.get(tx)!.estado)).toEqual(["ANULADO", "ANULADO"]);
    expect(o.state).toBe("cancel");
  });

  it("si se pagó el que no es vigente, lo anota, avisa y no anula", async () => {
    const { t, o, anterior } = await conDosQr();
    t.mqs.pagar(anterior);
    expect(await t.limpiar()).toMatchObject({ por_revisar: 1 });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "no_vigente", tx: anterior })]);
    expect(o.state).toBe("draft");
  });

  it("si uno sigue vigente después de cerrarlo, no anula el pedido", async () => {
    const { t, o, anterior, vigente } = await conDosQr();
    const cancelar = t.d.payments.cancel!.bind(t.d.payments);
    t.d.payments.cancel = async (tx) => (tx === anterior ? undefined : cancelar(tx));
    expect(await t.limpiar()).toMatchObject({ cobro_vigente: 1 });
    expect(o.state).toBe("draft");
    expect(t.mqs.cobros.get(vigente)!.estado).toBe("QR_ACTIVO");
  });

  describe.each(["anterior", "vigente"] as const)("el QR %s figura vencido", (cual) => {
    const conVencido = async () => {
      const r = await conDosQr();
      r.t.mqs.cobros.get(r[cual])!.estado = "VENCIDO";
      return { ...r, tx: r[cual] };
    };

    it("sin pago: lo verifica con el banco y anula el pedido", async () => {
      const { t, o, tx } = await conVencido();
      expect(await t.limpiar()).toMatchObject({ anulados: 1 });
      expect(t.mqs.cobros.get(tx)!.estado).toBe("ANULADO");
      expect(o.state).toBe("cancel");
    });

    it("pagado tarde: lo anota y avisa ese mismo día, una sola vez, y no anula el pedido", async () => {
      const { t, o, tx } = await conVencido();
      t.mqs.pagosTardios.add(tx);
      for (let dia = 1; dia <= 2; dia++) {
        expect(await t.limpiar()).toMatchObject({ por_revisar: 1 });
        expect(alertas()).toHaveLength(dia === 1 ? 1 : 0);
        if (dia === 1) expect(alertas()[0]).toMatchObject({ alerta: "pago_revisar", motivo: cual === "vigente" ? "monto_distinto" : "no_vigente", ref: o.name, tx });
        expect(t.notas(o.id).filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
        lineas.length = 0;
      }
      expect(o.state).toBe("draft");
    });

    it("al anularlo no responde y tampoco se puede releer: no anula el pedido y lo cuenta", async () => {
      const { t, o, tx } = await conVencido();
      const cancelar = t.d.payments.cancel!.bind(t.d.payments);
      t.d.payments.cancel = async (x) => {
        if (x !== tx) return cancelar(x);
        t.mqs.falla = "red";
        throw new Error("el banco no responde");
      };
      expect(await t.limpiar()).toMatchObject({ con_error: 1 });
      expect(o.state).toBe("draft");
      expect(alertas()).toEqual([]);
    });

    it("el banco no responde: ese día no anula el pedido, y al siguiente sí", async () => {
      const { t, o, tx } = await conVencido();
      t.mqs.anulacionFalla.set(tx, { status: 503, codigo: "SERVICIO_NO_DISPONIBLE" });
      expect(await t.limpiar()).toMatchObject({ con_error: 1 });
      expect(o.state).toBe("draft");
      t.mqs.anulacionFalla.clear();
      lineas.length = 0;
      expect(await t.limpiar()).toMatchObject({ anulados: 1 });
    });
  });

  it("una nota que nombra el QR de otro pedido no lo cierra", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    const ajeno = await t.conQr({ write_date: "2026-12-30 10:00:00" });
    t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body: `<p>QR emitido (manejoqr) x transacción ${ajeno.tx}</p>` });
    expect(await t.limpiar()).toMatchObject({ sin_rastro: 1 });
    expect(t.mqs.cobros.get(ajeno.tx)!.estado).toBe("QR_ACTIVO");
    expect(o.state).toBe("draft");
  });

  it("una nota de QR ilegible junto a la del vigente: no se puede saber", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body: "<p>QR emitido por otra versión</p>" });
    expect(await t.limpiar()).toMatchObject({ sin_rastro: 1 });
    expect(o.state).toBe("draft");
  });

  it("si se pagó el anterior y Odoo falla al anotarlo, igual avisa", async () => {
    const { t, o, anterior } = await conDosQr();
    t.mqs.pagar(anterior);
    // Odoo deja de responder en cuanto se consulta el QR anterior.
    t.antes.push(() => {
      if (t.mqs.pedidos.some((p) => p.ruta.includes(anterior))) throw new TypeError("fetch failed");
    });
    expect(await t.limpiar()).toMatchObject({ con_error: 1 });
    expect(alertas()).toContainEqual(expect.objectContaining({ alerta: "pago_revisar", motivo: "sin_registrar", ref: o.name, tx: anterior }));
    expect(o.state).toBe("draft");
  });

  it("si Odoo falla, avisa el pago del QR vigente aunque el pedido se haya renombrado, y no el de otro pedido", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    const ajeno = await t.conQr({ write_date: "2026-12-30 10:00:00" });
    t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body: `<p>QR emitido (manejoqr) x transacción ${ajeno.tx}</p>` });
    o.name = "RENOMBRADO";
    t.mqs.pagar(tx);
    t.mqs.pagar(ajeno.tx);
    t.fallas.add("sale.order.action_confirm");
    expect(await t.limpiar()).toMatchObject({ con_error: 1 });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "sin_registrar", ref: "RENOMBRADO", tx })]);
  });

  it("no sigue cerrando QR sin margen de tiempo", async () => {
    const { t, o, anterior } = await conDosQr();
    expect(await t.limpiar(() => (t.mqs.pedidos.length ? 9_000 : 45_000))).toMatchObject({ sin_tiempo: 1 });
    expect(t.mqs.cobros.get(anterior)!.estado).toBe("QR_ACTIVO");
    expect(o.state).toBe("draft");
  });

  it("si uno no se deja cerrar o es de otro proveedor, no anula el pedido", async () => {
    const { t, o, anterior } = await conDosQr();
    t.mqs.anulacionFalla.set(anterior, { status: 409, codigo: "PAGO_TARDIO_EN_REVISION" });
    expect(await t.limpiar()).toMatchObject({ con_error: 1 });
    t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body: "<p>QR emitido (otro) por Bs 1.00 — transacción X1</p>" });
    t.mqs.anulacionFalla.clear();
    lineas.length = 0;
    expect(await t.limpiar()).toMatchObject({ sin_proveedor: 1 });
    expect(o.state).toBe("draft");
  });
});

it("un QR pagado que Odoo no deja confirmar avisa `pago_revisar`, y el pedido no se anula", async () => {
  const t = preparar();
  const { o, tx } = await t.conQr();
  t.mqs.pagar(tx);
  t.fallas.add("sale.order.action_confirm");
  expect(await t.limpiar()).toMatchObject({ con_error: 1 });
  expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "sin_registrar", ref: o.name, tx })]);
  expect(o.state).toBe("draft");
});

describe("si algo cambia mientras anula", () => {
  /** El `read` de la orden que precede a la anulación. */
  const relectura = (m: string) => m === "read";
  const sinComprobar = (ref: string, cobro = {}) => expect.objectContaining({ severity: "ERROR", alerta: "cobro_por_verificar", motivo: "anulacion_sin_comprobar", ref, ...cobro });

  it.each([
    ["un pago por revisar", "<p>REVISAR: ya no es el cobro vigente [revisar:manejoqr:T0]</p>"],
    ["un cobro con tarjeta", "<p>Cobro con tarjeta emitido (libelula) por Bs 1.00 — transacción T1</p>"],
  ])("llega la nota de %s después de leer el lote: no lo anula", async (_, body) => {
    const t = preparar();
    const { o } = await t.conQr();
    let puesta = false;
    t.despues.push((m) => {
      if (m !== "search_read" || puesta || !t.mqs.pedidos.length) return;
      puesta = true;
      t.bd["mail.message"].push({ id: 1, model: "sale.order", res_id: o.id, body });
    });
    // Con el QR ya consultado, la nota se escribe antes de la relectura final.
    expect(await t.limpiar()).toMatchObject({ cambiaron: 1 });
    expect(o.state).toBe("draft");
  });

  it("el proveedor falla en la comprobación posterior: avisa que no se pudo comprobar", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.despues.push((m) => void (m === "action_cancel" && (t.mqs.falla = "red")));
    const r = await t.limpiar();
    expect(r).toMatchObject({ sin_comprobar: 1 });
    expect(r).not.toHaveProperty("anulados");
    expect(alertas()).toEqual([sinComprobar(o.name, { proveedor: "manejoqr", tx })]);
  });

  it("el banco detecta un pago aún sin conciliar justo al anular: avisa que no se pudo comprobar", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.despues.push((m) => void (m === "action_cancel" && (t.mqs.cobros.get(tx)!.estado = "PAGO_DETECTADO")));
    expect(await t.limpiar()).toMatchObject({ sin_comprobar: 1 });
    expect(alertas()).toEqual([sinComprobar(o.name, { tx })]);
  });

  it("el cobro pasa a revisión justo al anular: anota el pago y avisa `pago_revisar`", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.despues.push((m) => void (m === "action_cancel" && (t.mqs.cobros.get(tx)!.estado = "EN_REVISION")));
    expect(await t.limpiar()).toMatchObject({ anulados: 1 });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "orden_anulada", ref: o.name, tx })]);
    expect(t.notas(o.id).filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("el comprador recibe su primer QR justo al anular: avisa con ese cobro", async () => {
    const t = preparar();
    const o = t.pedido();
    t.despues.push((m) => void (m === "action_cancel" && (o.reference = "manejoqr:nuevo")));
    expect(await t.limpiar()).toMatchObject({ sin_comprobar: 1 });
    expect(alertas()).toEqual([sinComprobar(o.name, { proveedor: "manejoqr", tx: "nuevo" })]);
  });

  it("Odoo no responde y todavía no figura anulado: puede anularse después, así que avisa", async () => {
    const t = preparar();
    const o = t.pedido();
    t.antes.push((m) => {
      if (m === "action_cancel") throw new TypeError("fetch failed");
    });
    expect(await t.limpiar()).toMatchObject({ sin_comprobar: 1 });
    expect(alertas()).toEqual([sinComprobar(o.name)]);
  });

  it("el comprador pide otro QR entre la lista y la lectura del lote: ya no está vencido", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.mqs.cobros.get(tx)!.estado = "VENCIDO";
    let listas = 0;
    let nuevo = "";
    t.despues.push(async (m) => {
      if (m !== "search_read" || ++listas !== 1) return;
      nuevo = (await emitirQr(t.d, (await t.commerce.getOrder(o.name))!)).transactionId;
      o.write_date = "2026-12-30 10:30:00";
    });
    const r = await t.limpiar();
    expect(r).toMatchObject({ severity: "INFO", pendientes: 0 });
    expect(r).not.toHaveProperty("anulados");
    expect(o.state).toBe("draft");
    expect(nuevo).not.toBe(tx);
    expect(t.mqs.cobros.get(nuevo)!.estado).toBe("QR_ACTIVO");
  });

  it("el equipo confirmó el pedido antes de la relectura: no lo anula", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    t.antes.push((m) => void (relectura(m) && (o.state = "sale")));
    expect(await t.limpiar()).toMatchObject({ cambiaron: 1 });
    expect(o.state).toBe("sale");
    expect(t.metodos()).not.toContain("action_cancel");
  });

  it("el comprador pidió otro QR antes de la relectura: no lo anula", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    t.antes.push((m) => void (relectura(m) && (o.reference = "manejoqr:nuevo")));
    expect(await t.limpiar()).toMatchObject({ cambiaron: 1 });
    expect(o.state).toBe("draft");
  });

  it("aparece un pago justo al anular: queda anotado y avisa `pago_revisar`", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.despues.push((m) => {
      if (m !== "action_cancel") return;
      t.mqs.cobros.get(tx)!.estado = "QR_ACTIVO";
      t.mqs.pagar(tx);
    });
    expect(await t.limpiar()).toMatchObject({ anulados: 1 });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "orden_anulada", ref: o.name, tx })]);
    expect(t.notas(o.id).filter((n) => n.startsWith("REVISAR"))).toHaveLength(1);
  });

  it("un aviso de pago que llega después de anular también avisa", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    await t.limpiar();
    t.mqs.cobros.get(tx)!.estado = "QR_ACTIVO";
    t.mqs.pagar(tx);
    await procesarEvento(t.d, { transactionId: tx, orderRef: o.name, status: "paid" });
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "pago_revisar", motivo: "orden_anulada" })]);
  });

  it("Odoo anula pero la respuesta no llega: igual comprueba el pago", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    t.despues.push((m) => {
      if (m === "action_cancel") throw new TypeError("fetch failed");
    });
    expect(await t.limpiar()).toMatchObject({ anulados: 1 });
    expect(o.state).toBe("cancel");
    expect(t.mqs.pedidos.at(-1)!.metodo).toBe("GET");
  });
});

describe("tiempo", () => {
  it("sin tiempo no lee ni anula nada, y queda para mañana", async () => {
    const t = preparar();
    t.pedido();
    expect(await t.limpiar(() => 14_000)).toMatchObject({ severity: "WARNING" });
    expect(t.metodos()).toEqual([]);
  });

  it("si el tiempo se acaba antes de anular, el pedido queda igual", async () => {
    const t = preparar();
    const { o } = await t.conQr();
    let queda = 45_000;
    t.antes.push((m) => void (m === "search_read" && t.mqs.pedidos.length > 1 && (queda = 9_000)));
    expect(await t.limpiar(() => queda)).toMatchObject({ sin_tiempo: 1 });
    expect(o.state).toBe("draft");
  });

  it("corta a tiempo y dice qué pedido quedó sin comprobar", async () => {
    const t = preparar();
    const { o, tx } = await t.conQr();
    t.despues.push((m) => (m === "action_cancel" ? new Promise(() => {}) : undefined));
    let lecturas = 0;
    // La segunda lectura del reloj es el plazo total.
    await t.limpiar(() => (lecturas++ === 1 ? 300 : 45_000));
    expect(alertas()).toEqual([expect.objectContaining({ alerta: "cobro_por_verificar", motivo: "anulacion_sin_comprobar", ref: o.name, proveedor: "manejoqr", tx })]);
    expect(resumen()).toMatchObject({ severity: "WARNING", pendientes: 1 });
  });

  it("no empieza pedidos sin margen y dice cuántos quedaron", async () => {
    const t = preparar();
    for (let i = 0; i < 9; i++) t.pedido();
    let queda = 45_000;
    t.despues.push((m) => void (m === "action_cancel" && (queda = 12_000)));
    // Los tres que ya estaban en curso terminan; los demás siguen al día siguiente.
    expect(await t.limpiar(() => queda)).toMatchObject({ severity: "WARNING", anulados: 3, pendientes: 6 });
  });

  it("el orden cambia de un día a otro: los que siempre gastan tiempo no tapan a los demás", async () => {
    const t = preparar();
    for (let i = 0; i < 30; i++) t.pedido({ locked: true });
    const o = t.pedido();
    for (let dia = 0; dia < 200 && o.state === "draft"; dia++) {
      let queda = 45_000;
      let vistos = 0;
      t.antes.length = 0;
      t.antes.push((m) => void (m === "action_cancel" && ++vistos >= 6 && (queda = 12_000)));
      await t.limpiar(() => queda);
    }
    expect(o.state).toBe("cancel");
  });

  it("reparte los pedidos entre los lotes en un orden distinto cada día", async () => {
    const t = preparar();
    for (let i = 0; i < 150; i++) t.pedido({}, null);
    const leer = vi.spyOn(t.commerce.limpieza, "leer");
    await t.limpiar();
    const primero = leer.mock.calls[0][0];
    expect(primero).toHaveLength(100);
    expect(Math.max(...primero)).toBeGreaterThan(110);
  });

  it("si la lista llega a su tope, lo registra", async () => {
    const t = preparar();
    for (let i = 0; i < 5001; i++) t.pedido({}, null);
    await t.limpiar();
    expect(registros()).toContainEqual(expect.objectContaining({ severity: "WARNING", message: "Hay más pedidos vencidos de los que la limpieza lee en un día" }));
  });

  it("lee por lotes de 100 y los recorre todos", async () => {
    const t = preparar();
    for (let i = 0; i < 100; i++) t.pedido({}, null);
    const o = t.pedido();
    expect(await t.limpiar()).toMatchObject({ sin_rastro: 100, anulados: 1, pendientes: 0 });
    expect(o.state).toBe("cancel");
  });
});

describe("dentro de la tarea diaria", () => {
  const VIGILANTE = "https://vigilante.test/ping/x";

  it("va después del aviso al vigilante y recibe el tiempo que sobra", async () => {
    const orden: string[] = [];
    vi.stubGlobal("fetch", async () => (orden.push("aviso"), new Response("OK")));
    let queda = 0;
    const bien = await ejecutarTareaDiaria({ contarPagosPorRevisar: async () => 0 }, VIGILANTE, async (restante) => {
      orden.push("limpieza");
      queda = restante();
    });
    expect([bien, orden]).toEqual([true, ["aviso", "limpieza"]]);
    expect(queda).toBeGreaterThan(45_000);
    expect(queda).toBeLessThanOrEqual(50_000);
  });

  it.each(["la lectura de los pagos por revisar", "el aviso"])("si falla %s, ese día no limpia", async (falla) => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: falla === "el aviso" ? 500 : 200 }));
    const limpiar = vi.fn();
    const contar = async () => (falla === "el aviso" ? 0 : Promise.reject(new Error("sin Odoo")));
    expect(await ejecutarTareaDiaria({ contarPagosPorRevisar: contar }, VIGILANTE, limpiar)).toBe(false);
    expect(limpiar).not.toHaveBeenCalled();
  });

  it("si Odoo no deja leer los pedidos, lo registra y no lanza", async () => {
    const t = preparar();
    t.pedido();
    t.fallas.add("mail.message.search_read");
    expect(await t.limpiar()).toMatchObject({ severity: "WARNING", pendientes: 1 });
    expect(registros()).toContainEqual(expect.objectContaining({ severity: "ERROR", message: "La limpieza de pedidos se interrumpió" }));
    expect(t.metodos()).not.toContain("action_cancel");
  });

  it.each([{}, false, null])("una respuesta anómala de Odoo (%j) no se toma por una lista vacía", async (respuesta) => {
    const t = preparar();
    const c = construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE });
    const odoo = new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE, protocol: "json2", fetchImpl: async () => Response.json(respuesta) });
    await limpiarPedidos({ ...t.d, commerce: new OdooCommerceProvider(c, odoo) }, () => 45_000);
    expect(registros()).toContainEqual(expect.objectContaining({ severity: "ERROR", message: "La limpieza de pedidos se interrumpió" }));
  });

  it("en modo semilla no hace nada y lo dice", async () => {
    const t = preparar();
    await limpiarPedidos({ ...t.d, commerce: new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 }) }, () => 45_000);
    expect(registros()).toEqual([expect.objectContaining({ severity: "WARNING" })]);
  });
});
