import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const entorno = vi.hoisted(() => ({ d: null as unknown }));
vi.mock("@/lib/checkout", () => ({ dependencias: () => entorno.d }));

import { POST as webhook } from "@/app/api/pagos/webhook/[proveedor]/route";
import { POST as simularPago } from "@/app/api/pedidos/[ref]/simular-pago/route";
import { registrarAlerta } from "@/lib/alertas";
import { consultarEstado, emitirQr, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import { construirConfig, getConfig, reiniciarConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { ManejoQrProvider, firmarAviso } from "@/lib/payments/manejoqr";
import { CABECERA_FIRMA, MockQrProvider, firmar } from "@/lib/payments/mock";
import { CABECERA_TOKEN_PEDIDO } from "@/lib/pedido-token";
import { tokenOrdenDeConfig } from "@/lib/security/token";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/**
 * Contrato con la alerta de Cloud Monitoring: filtra por `severity` y `alerta`, y el correo muestra
 * `ref`, `proveedor`, `tx` y `motivo`. Cambiar un nombre apaga la alerta sin que nada más falle.
 */

const REF = "S00012";
const SECRETO = "s".repeat(40);
const CLAVES = ["severity", "message", "alerta", "ref", "proveedor", "tx", "motivo"];
const lineas: string[] = [];
const alertas = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => "alerta" in r);

beforeEach(() => {
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
  reiniciarConfig();
});
afterEach(() => {
  try {
    for (const a of alertas()) {
      expect(a.severity).toBe("ERROR");
      expect(Object.keys(a).filter((k) => !CLAVES.includes(k))).toEqual([]);
    }
  } finally {
    lineas.length = 0;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    reiniciarConfig();
  }
});

function preparar(orden: Record<string, unknown> = {}) {
  const bd = bdEjemplo();
  bd["sale.order"].push({
    id: 12, name: REF, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"],
    reference: false, partner_id: [50, "Ana"], date_order: "2026-12-30 10:00:00", ...orden,
  });
  const fallas = new Set<string>();
  const falso = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const clave = "clave-api-de-prueba-0123456789";
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: clave,
    EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.96",
  });
  const commerce = new OdooCommerceProvider(
    c,
    new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: clave, login: "api", protocol: "json2", fetchImpl: falso.fetchImpl }),
    undefined,
    async () => {},
  );
  const payments = new MockQrProvider(SECRETO);
  const d: Dependencias = { commerce, payments, catalogo: () => commerce.loadCatalog(), envios: [], minutosQr: 30 };
  entorno.d = d;
  const so = bd["sale.order"][0];
  return {
    d, payments, fallas, so,
    emitir: async () => (await emitirQr(d, (await commerce.getOrder(REF))!)).transactionId,
  };
}

const avisar = (tx: string, secreto = SECRETO, extra: Record<string, unknown> = { status: "paid" }) => {
  const cuerpo = JSON.stringify({ transactionId: tx, ...extra });
  return webhook(
    new Request("https://walisuma.test/api/pagos/webhook/mock/", { method: "POST", headers: { [CABECERA_FIRMA]: firmar(cuerpo, secreto) }, body: cuerpo }),
    { params: Promise.resolve({ proveedor: "mock" }) },
  );
};

describe("pago_revisar", () => {
  it("avisa una vez, con los datos para ubicar el pago", async () => {
    const t = preparar();
    const tx = await t.emitir();
    t.so.state = "cancel";
    for (let i = 0; i < 2; i++) expect((await avisar(tx)).status).toBe(200);
    expect(alertas()).toEqual([
      { severity: "ERROR", message: "Pago sin aplicar: requiere revisión", alerta: "pago_revisar", ref: REF, proveedor: "mock", tx, motivo: "orden_anulada" },
    ]);
  });

  it("avisa si otra persona confirma la orden mientras se verifica el pago", async () => {
    const t = preparar();
    const tx = await t.emitir();
    await t.payments.simularPago(tx);
    const original = t.payments.getStatus.bind(t.payments);
    t.payments.getStatus = async (x) => {
      t.so.state = "sale";
      return original(x);
    };
    await consultarEstado(t.d, REF);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", ref: REF, tx, motivo: "orden_ya_confirmada" }]);
  });

  it("avisa si el cliente pide otro QR y el anterior se pagó por otro monto", async () => {
    const t = preparar();
    const tx = await t.emitir();
    await t.payments.simularPago(tx, 1);
    await expect(t.emitir()).rejects.toMatchObject({ status: 409 });
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", ref: REF, tx, motivo: "monto_distinto" }]);
  });

  it("avisa si se paga un cobro que ya no es el vigente", async () => {
    const t = preparar();
    const tx = await t.emitir();
    t.so.reference = "mock:OTRO";
    await avisar(tx);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", ref: REF, tx, motivo: "no_vigente" }]);
  });

  it("un pago correcto y su aviso repetido no avisan", async () => {
    const t = preparar();
    const tx = await t.emitir();
    for (let i = 0; i < 2; i++) await avisar(tx);
    expect(t.so.state).toBe("sale");
    expect(alertas()).toEqual([]);
  });

  it.each([
    ["S99999", { ref: "S99999" }],
    ["<b>x</b>", {}],
    [undefined, {}],
  ])("un pago de una orden que no existe (%s) deja su único rastro aquí", async (orderRef, esperado) => {
    const t = preparar();
    t.payments.getStatus = async (transactionId) => ({ transactionId, orderRef, status: "paid", amountBob: 1, requestedBob: 1 });
    expect(await procesarEvento(t.d, { transactionId: "T1", orderRef, status: "paid" })).toBeNull();
    expect(alertas()).toHaveLength(1);
    const { alerta, ref, tx, motivo } = alertas()[0];
    expect({ alerta, tx, motivo, ...(ref ? { ref } : {}) }).toEqual({ alerta: "pago_revisar", tx: "T1", motivo: "orden_inexistente", ...esperado });
  });

  it("un aviso sin referencia que el proveedor no ratifica no avisa", async () => {
    const t = preparar();
    t.payments.getStatus = async (transactionId) => ({ transactionId, status: "pending" });
    expect(await procesarEvento(t.d, { transactionId: "T1", status: "paid" })).toBeNull();
    expect(alertas()).toEqual([]);
  });

  it.each(["al recibir el aviso", "al confirmar la orden"])("si la nota no se puede guardar %s, avisa «sin_registrar» y falla para que se reintente", async (caso) => {
    const t = preparar();
    const tx = await t.emitir();
    await t.payments.simularPago(tx);
    t.fallas.add("sale.order.message_post");
    if (caso === "al recibir el aviso") t.so.state = "cancel";
    else {
      const original = t.payments.getStatus.bind(t.payments);
      t.payments.getStatus = async (x) => {
        t.so.state = "sale";
        return original(x);
      };
    }
    await expect(consultarEstado(t.d, REF)).rejects.toThrow();
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", ref: REF, tx, motivo: "sin_registrar" }]);
  });
});

describe("aviso_pago_fallido", () => {
  it("un aviso auténtico que termina en error avisa y responde 503 para que se reintente", async () => {
    const t = preparar();
    const tx = await t.emitir();
    t.fallas.add("sale.order.search_read");
    expect((await avisar(tx)).status).toBe(503);
    expect(alertas()).toMatchObject([{ alerta: "aviso_pago_fallido", ref: REF, proveedor: "mock", tx, motivo: "error_al_procesar" }]);
  });

  it("un aviso auténtico que no se reconoce avisa y sigue respondiendo 401", async () => {
    preparar();
    expect((await avisar("T1", SECRETO, { status: "otro" })).status).toBe(401);
    expect((await avisar("T1")).status).toBe(401); // transacción que el simulador no conoce
    const cuerpo = "no es json";
    const headers = { [CABECERA_FIRMA]: firmar(cuerpo, SECRETO) };
    const roto = new Request("https://walisuma.test/api/pagos/webhook/mock/", { method: "POST", headers, body: cuerpo });
    expect((await webhook(roto, { params: Promise.resolve({ proveedor: "mock" }) })).status).toBe(401);
    const esperada = { alerta: "aviso_pago_fallido", proveedor: "mock", motivo: "aviso_no_reconocido" };
    expect(alertas()).toMatchObject([esperada, esperada, esperada]);
  });

  it("lo mismo con ManejoQRSimple", async () => {
    const t = preparar();
    const falso = new ManejoQrFalso();
    t.d.payments = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, produccion: false, fetch: (u, i) => falso.fetch(u, i) });
    for (const cuerpo of ['{"evento":"otro"}', "no es json"]) {
      const headers = { "x-mqs-firma": firmarAviso(cuerpo, SECRETO_AVISO_FALSO, Math.floor(Date.now() / 1000)) };
      const r = await webhook(new Request("https://walisuma.test/api/pagos/webhook/manejoqr/", { method: "POST", headers, body: cuerpo }), {
        params: Promise.resolve({ proveedor: "manejoqr" }),
      });
      expect(r.status).toBe(401);
    }
    expect(alertas().map((a) => a.motivo)).toEqual(["aviso_no_reconocido", "aviso_no_reconocido"]);
  });

  it("una firma falsa no puede disparar la alerta", async () => {
    preparar();
    for (const extra of [{ status: "paid" }, { status: "otro" }]) expect((await avisar("T1", "x".repeat(40), extra)).status).toBe(401);
    expect(alertas()).toEqual([]);
  });
});

it("cobro_por_verificar: el cobro de un proveedor no configurado no se mezcla con los pagos por revisar", async () => {
  const t = preparar({ reference: "desconocido:T1" });
  await expect(t.emitir()).rejects.toMatchObject({ status: 409 });
  expect(alertas()).toMatchObject([{ alerta: "cobro_por_verificar", ref: REF, proveedor: "desconocido", tx: "T1", motivo: "proveedor_no_configurado" }]);
});

it("omite los identificadores que no tienen forma de tales", () => {
  registrarAlerta("pago_revisar", { ref: "a b", proveedor: "x\ny", tx: "T1 <script>", motivo: "sin_registrar" });
  expect(Object.keys(alertas()[0]).sort()).toEqual(["alerta", "message", "motivo", "severity"]);
});

describe("simular-pago con otro monto", () => {
  const simular = (body?: string, headers: Record<string, string> = {}) =>
    simularPago(
      new Request(`https://walisuma.test/api/pedidos/${REF}/simular-pago/`, {
        method: "POST",
        headers: { [CABECERA_TOKEN_PEDIDO]: tokenOrdenDeConfig(REF, getConfig()), ...headers },
        body,
      }),
      { params: Promise.resolve({ ref: REF }) },
    );

  it("deja el pago en revisión y dispara la alerta", async () => {
    const t = preparar();
    const tx = await t.emitir();
    const r = await simular('{"montoBob":1.15}');
    expect(await r.json()).toMatchObject({ status: "pending_payment", payment: { status: "review" } });
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", tx, motivo: "monto_distinto" }]);
  });

  it("sin cuerpo confirma como siempre", async () => {
    const t = preparar();
    await t.emitir();
    expect(await (await simular()).json()).toMatchObject({ status: "paid" });
    expect(alertas()).toEqual([]);
  });

  it.each(['{"montoBob":0}', '{"montoBob":-1}', '{"montoBob":1.234}', '{"montoBob":"5"}', '{"montoBob":1e9}', '{"monto":5}', "[]", "x"])("rechaza %s sin pagar", async (cuerpo) => {
    const t = preparar();
    const tx = await t.emitir();
    expect([400, 422]).toContain((await simular(cuerpo)).status);
    expect((await t.payments.getStatus(tx)).status).toBe("pending");
  });

  it("no existe en producción, ni con el simulador habilitado allí", async () => {
    const t = preparar();
    const tx = await t.emitir();
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("SITE_URL", "https://walisuma.test");
    vi.stubEnv("ORDER_TOKEN_SECRET", SECRETO);
    vi.stubEnv("REVALIDATE_SECRET", SECRETO);
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", SECRETO);
    vi.stubEnv("PAYMENTS_ALLOW_MOCK_IN_PRODUCTION", "true");
    vi.stubEnv("TURNSTILE_DISABLED_IN_PRODUCTION", "true");
    vi.stubEnv("COMMERCE_PROVIDER", "odoo");
    vi.stubEnv("ODOO_URL", "https://erp.walisuma.test");
    vi.stubEnv("ODOO_DB", "walisuma");
    vi.stubEnv("ODOO_API_KEY", "clave-api-de-prueba-0123456789");
    reiniciarConfig();
    expect(getConfig().APP_ENV).toBe("production");
    // El token es válido en producción: lo que rechaza es la barrera, no la autorización.
    const r = await simular('{"montoBob":1}');
    expect([r.status, await r.json()]).toEqual([404, { error: "No disponible" }]);
    expect((await t.payments.getStatus(tx)).status).toBe("pending");
  });

  it("no existe con un proveedor real", async () => {
    const t = preparar({ reference: "manejoqr:c1" });
    t.d.payments = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, produccion: false });
    const r = await simular();
    expect([r.status, await r.json()]).toEqual([404, { error: "No disponible" }]);
  });

  it("sin el token de la orden o desde otro sitio no hace nada", async () => {
    const t = preparar();
    const tx = await t.emitir();
    expect((await simular('{"montoBob":1}', { [CABECERA_TOKEN_PEDIDO]: "falso" })).status).toBe(404);
    expect((await simular('{"montoBob":1}', { origin: "https://ajeno.test" })).status).toBe(403);
    expect((await t.payments.getStatus(tx)).status).toBe("pending");
  });
});
