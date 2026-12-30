import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const entorno = vi.hoisted(() => ({ d: null as unknown }));
vi.mock("@/lib/checkout", () => ({ dependencias: () => entorno.d }));

import { GET as avisoGet, POST as avisoPost } from "@/app/api/pagos/webhook/libelula/[intento]/[firma]/route";
import { GET as verPedido } from "@/app/api/pedidos/[ref]/route";
import { POST as pagarConTarjeta } from "@/app/api/pedidos/[ref]/tarjeta/route";
import { consultarEstado, emitirQr, iniciarTarjeta, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig, getConfig, reiniciarConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { crearTarjeta } from "@/lib/payments";
import { LibelulaClient, rutaAviso } from "@/lib/payments/libelula";
import { MockQrProvider } from "@/lib/payments/mock";
import { CABECERA_TOKEN_PEDIDO } from "@/lib/pedido-token";
import { tokenOrdenDeConfig } from "@/lib/security/token";
import { LibelulaFalso } from "./libelula-falso";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Compra con tarjeta de punta a punta, contra Libélula y Odoo simulados. */

const APPKEY = "llave-de-prueba-ficticia";
const SECRETO = "secreto-ficticio-de-pruebas-0123456789";
const CLAVE_ODOO = "clave-api-de-prueba-0123456789";
const REF = "S00012";
const INTENTO = `s.${REF}.6960.20261230`;
const AHORA = Date.parse("2026-12-30T15:00:00Z");
const CON_TARJETA = {
  APP_ENV: "staging", SITE_URL: "https://staging.walisuma.test", ORDER_TOKEN_SECRET: "o".repeat(40),
  CARD_PAYMENT_PROVIDER: "libelula", LIBELULA_APPKEY: APPKEY, LIBELULA_AVISO_SECRETO: SECRETO, LIBELULA_MODO: "pruebas",
  LIBELULA_APPKEY_SHA256: createHash("sha256").update(APPKEY).digest("hex"),
};

const lineas: string[] = [];
const alertas = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => "alerta" in r);

beforeEach(() => {
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
  (globalThis as unknown as { __walisumaLimites?: Map<string, unknown> }).__walisumaLimites?.clear();
  vi.stubEnv("ORDER_TOKEN_SECRET", "o".repeat(40));
  reiniciarConfig();
});
afterEach(() => {
  // Ningún registro lleva la llave, el correo del comprador ni la firma del aviso.
  const firma = rutaAviso(INTENTO, SECRETO).split("/").at(-2)!;
  for (const secreto of [APPKEY, SECRETO, "cliente@ejemplo.bo", firma]) expect(lineas.join("\n")).not.toContain(secreto);
  lineas.length = 0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  reiniciarConfig();
});

function preparar(orden: Record<string, unknown> = {}) {
  const ref = String(orden.name ?? REF);
  const bd = bdEjemplo();
  bd["sale.order"].push({
    id: 12, name: ref, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"],
    reference: false, partner_id: [50, "Ana"], date_order: "2026-12-30 10:00:00", ...orden,
  });
  const fallas = new Set<string>();
  const odoo = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE_ODOO,
    EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.96",
  });
  const commerce = new OdooCommerceProvider(
    c, new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE_ODOO, protocol: "json2", fetchImpl: odoo.fetchImpl }), undefined, async () => {},
  );
  const payments = new MockQrProvider("s".repeat(40));
  const falso = new LibelulaFalso(APPKEY);
  const reloj = { ahora: AHORA };
  const tarjeta = new LibelulaClient({ appkey: APPKEY, secretoAviso: SECRETO, ambiente: "staging", fetch: falso.fetch, reloj: () => reloj.ahora });
  const d: Dependencias = {
    commerce, payments,
    proveedorPago: (id) => [payments, tarjeta].find((p) => p.id === id) ?? null,
    tarjeta: { proveedor: tarjeta, siteUrl: "https://staging.walisuma.test" },
    catalogo: () => commerce.loadCatalog(), envios: [], minutosQr: 30,
  };
  entorno.d = d;
  const so = bd["sale.order"][0]!;
  const leer = async () => (await commerce.getOrder(ref))!;
  return {
    d, bd, so, fallas, odoo, payments, tarjeta, falso, reloj, orden: leer,
    iniciar: async () => iniciarTarjeta(d, await leer()),
    pasarTiempo: (ms = 6_000) => void (reloj.ahora += ms),
    notas: () => (bd["mail.message"] ?? []).map((m) => String(m.body)),
    revisar: () => (bd["mail.message"] ?? []).map((m) => String(m.body)).filter((n) => n.startsWith("REVISAR")),
  };
}

function solicitud(ruta: "" | "tarjeta/", init: { metodo?: string; token?: string | null; cabeceras?: Record<string, string>; ref?: string } = {}) {
  const ref = init.ref ?? REF;
  const token = init.token === undefined ? tokenOrdenDeConfig(ref, getConfig()) : init.token;
  const req = new Request(`http://localhost:3000/api/pedidos/${encodeURIComponent(ref)}/${ruta}`, {
    method: init.metodo ?? (ruta ? "POST" : "GET"),
    headers: { host: "localhost:3000", ...(token ? { [CABECERA_TOKEN_PEDIDO]: token } : {}), ...init.cabeceras },
  });
  return [req, { params: Promise.resolve({ ref: encodeURIComponent(ref) }) }] as const;
}

function avisar(intento: string, o: { firma?: string; metodo?: "GET" | "POST"; ip?: string } = {}) {
  const [codificado, firma] = rutaAviso(intento, SECRETO).split("/").slice(-3, -1) as [string, string];
  const params = { intento: codificado, firma: o.firma ?? firma };
  const metodo = o.metodo ?? "GET";
  const req = new Request(`https://staging.walisuma.test/api/pagos/webhook/libelula/${params.intento}/${params.firma}/?transaction_id=x`, {
    method: metodo, headers: o.ip ? { "x-forwarded-for": o.ip } : {},
  });
  return (metodo === "GET" ? avisoGet : avisoPost)(req, { params: Promise.resolve(params) });
}

describe("1. apagada, el sitio queda igual", () => {
  const apagar = (t: ReturnType<typeof preparar>) => {
    t.d.tarjeta = null;
    t.d.proveedorPago = (id) => (id === t.payments.id ? t.payments : null);
  };

  it("la respuesta del pedido tiene exactamente los campos de siempre", async () => {
    const t = preparar();
    apagar(t);
    await emitirQr(t.d, await t.orden());
    const r = await verPedido(...solicitud(""));
    const j = await r.json();
    expect(Object.keys(j)).toEqual(["ref", "status", "createdAt", "customerName", "lines", "total", "currency", "payment"]);
    expect(j.payment).toEqual({ status: "pending", paidAt: null });
  });

  it("las dos rutas nuevas responden 404 sin tocar nada, incluso con firma válida", async () => {
    const t = preparar();
    apagar(t);
    expect((await pagarConTarjeta(...solicitud("tarjeta/"))).status).toBe(404);
    for (const metodo of ["GET", "POST"] as const) expect((await avisar(INTENTO, { metodo })).status).toBe(404);
    expect(t.falso.llamadas).toHaveLength(0);
    expect(t.odoo.llamadas).toHaveLength(0);
  });

  it("por omisión no hay tarjeta, y una variable de Libélula mal escrita no afecta al sitio", () => {
    expect(crearTarjeta(construirConfig({}))).toBeNull();
    const c = construirConfig({ LIBELULA_APPKEY: "x", LIBELULA_AVISO_SECRETO: "corto", LIBELULA_MODO: "otro", LIBELULA_APPKEY_SHA256: "zz" });
    expect(crearTarjeta(c)).toBeNull();
  });
});

describe("2. C1: la llave corresponde al ambiente", () => {
  const produccion = {
    ...CON_TARJETA, APP_ENV: "production", LIBELULA_MODO: "real", PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: "true", TURNSTILE_DISABLED_IN_PRODUCTION: "true",
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE_ODOO,
  };

  it("acepta pruebas fuera de producción y real en producción", () => {
    expect(crearTarjeta(construirConfig(CON_TARJETA))).toMatchObject({ siteUrl: "https://staging.walisuma.test", proveedor: { id: "libelula", medio: "card" } });
    expect(crearTarjeta(construirConfig(produccion))).not.toBeNull();
  });

  it.each([
    ["falta la llave", { LIBELULA_APPKEY: "" }, "LIBELULA_APPKEY"],
    ["falta el secreto del aviso", { LIBELULA_AVISO_SECRETO: "" }, "LIBELULA_AVISO_SECRETO"],
    ["secreto del aviso corto", { LIBELULA_AVISO_SECRETO: "corto" }, "LIBELULA_AVISO_SECRETO"],
    ["el secreto del aviso es el del QR", { PAYMENT_WEBHOOK_SECRET: SECRETO }, "LIBELULA_AVISO_SECRETO"],
    ["falta el modo", { LIBELULA_MODO: "" }, "LIBELULA_MODO"],
    ["falta la huella", { LIBELULA_APPKEY_SHA256: "" }, "LIBELULA_APPKEY_SHA256"],
    ["la huella es de otra llave", { LIBELULA_APPKEY_SHA256: "0".repeat(64) }, "LIBELULA_APPKEY_SHA256"],
    ["llave real fuera de producción", { LIBELULA_MODO: "real" }, "LIBELULA_MODO"],
    ["sitio sin https", { SITE_URL: "http://staging.walisuma.test" }, "SITE_URL"],
    ["proveedor desconocido", { CARD_PAYMENT_PROVIDER: "otro" }, "CARD_PAYMENT_PROVIDER"],
  ])("no arranca si %s", (_, cambio, campo) => {
    let mensaje = "";
    try {
      construirConfig({ ...CON_TARJETA, ...cambio });
    } catch (e) {
      mensaje = (e as Error).message;
    }
    expect(mensaje).toContain(`${campo}:`);
    expect(mensaje).not.toContain(APPKEY);
    expect(mensaje).not.toContain(CON_TARJETA.LIBELULA_APPKEY_SHA256);
  });

  it("no arranca producción con una llave de pruebas", () => {
    expect(() => construirConfig({ ...produccion, LIBELULA_MODO: "pruebas" })).toThrow(/LIBELULA_MODO/);
  });
});

describe("3. crear el cobro", () => {
  it("anula el QR, registra la deuda en BOB con el correo del comprador y guarda el intento", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    const r = await pagarConTarjeta(...solicitud("tarjeta/"));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ url: "https://pagos.libelula.bo/?id=1" });
    expect((await t.payments.getStatus(qr.transactionId)).status).toBe("failed");
    expect(t.so.reference).toBe(`libelula:${INTENTO}`);
    expect(t.falso.llamadas[0]!.cuerpo).toMatchObject({ email_cliente: "cliente@ejemplo.bo", moneda: "BOB", lineas_detalle_deuda: [{ costo_unitario: 69.6 }] });
    expect(String(t.falso.llamadas[0]!.cuerpo.url_retorno)).not.toContain(tokenOrdenDeConfig(REF, getConfig()));
    expect(t.notas().at(-1)).toMatch(/^Cobro con tarjeta emitido \(libelula\) por Bs 69\.60 — tipo de cambio 6\.96/);
  });

  it("repetir reutiliza el intento vigente y no agrega notas", async () => {
    const t = preparar();
    const a = await t.iniciar();
    const notas = t.notas().length;
    expect(await t.iniciar()).toEqual(a);
    expect(t.falso.deudas.size).toBe(1);
    expect(t.notas()).toHaveLength(notas);
  });

  it.each(["existente", "error", "silencioso"] as const)("dos solicitudes a la vez comparten la deuda si Libélula no duplica (%s)", async (modo) => {
    const t = preparar();
    t.falso.duplicado = modo;
    const [a, b] = await Promise.all([t.iniciar(), t.iniciar()]);
    expect(a).toEqual(b);
    expect(t.falso.deudas.size).toBe(1);
  });

  it("si el QR no se puede anular, no abre la tarjeta", async () => {
    const t = preparar();
    await emitirQr(t.d, await t.orden());
    t.payments.cancel = async () => { throw new Error("cobro en proceso"); };
    await expect(t.iniciar()).rejects.toThrow("cobro en proceso");
    expect(t.falso.llamadas).toHaveLength(0);
    expect(t.so.reference).toMatch(/^mock:/);
  });

  it("con el QR ya pagado no abre la tarjeta", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    await t.payments.simularPago(qr.transactionId);
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409 });
    expect(t.falso.llamadas).toHaveLength(0);
  });

  it("con un cobro de un proveedor no configurado no abre la tarjeta y avisa", async () => {
    const t = preparar({ reference: "desconocido:T1" });
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409 });
    expect(alertas()).toMatchObject([{ alerta: "cobro_por_verificar", proveedor: "desconocido", tx: "T1" }]);
    expect(t.falso.llamadas).toHaveLength(0);
  });

  it("con la tasa vencida no cobra ni anula el QR", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    t.d.commerce.getExchangeRate = async () => ({ usdToBob: 6.96, source: "odoo", at: "", effectiveDate: "2026-12-01", stale: true });
    await expect(t.iniciar()).rejects.toMatchObject({ status: 503 });
    expect((await t.payments.getStatus(qr.transactionId)).status).toBe("pending");
    expect(t.falso.llamadas).toHaveLength(0);
  });

  it.each(["sale", "cancel"])("una orden en estado %s no admite tarjeta", async (state) => {
    const t = preparar({ state });
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409 });
    expect(t.falso.llamadas).toHaveLength(0);
  });

  it("sin correo del comprador lo explica y no anula el QR", async () => {
    const t = preparar();
    const qr = await emitirQr(t.d, await t.orden());
    t.bd["res.partner"]![0]!.email = false;
    await expect(t.iniciar()).rejects.toMatchObject({ status: 422 });
    expect((await t.payments.getStatus(qr.transactionId)).status).toBe("pending");
  });

  it("si Libélula falla, la orden conserva su referencia y se puede volver al QR", async () => {
    const t = preparar();
    await emitirQr(t.d, await t.orden());
    const antes = t.so.reference;
    t.falso.proxima = () => new Response("no", { status: 502 });
    expect((await pagarConTarjeta(...solicitud("tarjeta/"))).status).toBe(503);
    expect(t.so.reference).toBe(antes);
    expect((await emitirQr(t.d, await t.orden())).transactionId).toBeTruthy();
  });

  it("de tarjeta a QR se permite; el pago posterior con tarjeta queda por revisar", async () => {
    const t = preparar();
    await t.iniciar();
    const qr = await emitirQr(t.d, await t.orden());
    expect(t.so.reference).toBe(`mock:${qr.transactionId}`);
    t.falso.pagar(INTENTO);
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("draft");
    expect(t.revisar()).toHaveLength(1);
    expect(t.revisar()[0]).toContain("por tarjeta (libelula)");
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", motivo: "no_vigente", proveedor: "libelula", tx: INTENTO, ref: REF }]);
  });

  it("no pasa a QR si la tarjeta se acaba de pagar, aunque segundos antes figurara pendiente", async () => {
    const t = preparar();
    await t.iniciar();
    await consultarEstado(t.d, REF);
    t.falso.pagar(INTENTO);
    await expect(emitirQr(t.d, await t.orden())).rejects.toMatchObject({ status: 409 });
    expect(t.so.reference).toBe(`libelula:${INTENTO}`);
  });

  it.each([
    ["otro origen", { cabeceras: { origin: "https://ajeno.test" } }, 403],
    ["sin token del pedido", { token: null }, 404],
    ["token de otro pedido", { token: "v2.zzzzzz." + "a".repeat(32) }, 404],
  ])("la ruta rechaza %s sin llamar a nadie", async (_, init, status) => {
    const t = preparar();
    expect((await pagarConTarjeta(...solicitud("tarjeta/", init))).status).toBe(status);
    expect(t.odoo.llamadas).toHaveLength(0);
    expect(t.falso.llamadas).toHaveLength(0);
  });

  it("exige el anti-bot cuando está activo, con su propia acción", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "0xAAAAAAAAclavepublica");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "0xAAAAAAAAclavesecretaficticia");
    reiniciarConfig();
    const t = preparar();
    expect((await pagarConTarjeta(...solicitud("tarjeta/"))).status).toBe(403);
    for (const [action, status] of [["qr", 403], ["tarjeta", 200]] as const) {
      vi.stubGlobal("fetch", async () => Response.json({ success: true, action }));
      expect((await pagarConTarjeta(...solicitud("tarjeta/", { cabeceras: { "x-turnstile-token": `t-${action}` } }))).status).toBe(status);
    }
    vi.unstubAllGlobals();
    expect(t.falso.deudas.size).toBe(1);
  });

  it("limita a cinco intentos por pedido, sin gastar los de otro", async () => {
    const t = preparar();
    const estados: number[] = [];
    for (let i = 0; i < 6; i++) estados.push((await pagarConTarjeta(...solicitud("tarjeta/"))).status);
    expect(estados).toEqual([200, 200, 200, 200, 200, 429]);
    t.bd["sale.order"].push({ ...t.so, id: 13, name: "S00013", reference: false });
    expect((await pagarConTarjeta(...solicitud("tarjeta/", { ref: "S00013" }))).status).toBe(200);
  });

  it.each([
    ["se paga", (t: ReturnType<typeof preparar>) => void Object.assign(t.so, { state: "sale" })],
    ["pasa a otro QR", (t: ReturnType<typeof preparar>) => void Object.assign(t.so, { reference: "mock:OTRO" })],
  ])("si el pedido %s en otra ventana mientras se crea el cobro, no entrega el enlace ni pisa la referencia", async (_, cambiar) => {
    const t = preparar();
    const crear = t.tarjeta.crearCobro.bind(t.tarjeta);
    t.tarjeta.crearCobro = async (s) => {
      const c = await crear(s);
      cambiar(t);
      return c;
    };
    const antes = t.so.reference;
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409 });
    expect([antes, "mock:OTRO"]).toContain(t.so.reference);
  });

  it("si el plazo de la tarjeta venció y no se puede abrir otro, dirige al QR", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.deudas.get(INTENTO)!.deuda_expirada = true;
    await expect(t.iniciar()).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/Pague con QR/) });
    expect((await emitirQr(t.d, await t.orden())).transactionId).toBeTruthy();
  });

  it("en modo semilla usa el correo del pedido", async () => {
    const seed = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
    const o = await seed.createOrder({
      quote: { lines: [], total: 1 } as unknown as Parameters<typeof seed.createOrder>[0]["quote"],
      customer: { name: "Ana", email: "ana@ejemplo.bo", phone: "70000000" },
    });
    expect(await seed.getCustomerEmail(o.ref)).toBe("ana@ejemplo.bo");
    expect(await seed.getCustomerEmail("NO-EXISTE")).toBeNull();
  });
});

describe("4. C6: el cobro ya estaba pagado", () => {
  it("si es el vigente, confirma la orden y conserva la referencia", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409, message: "La orden ya fue pagada" });
    expect(t.so).toMatchObject({ state: "sale", reference: `libelula:${INTENTO}` });
    expect(t.revisar()).toHaveLength(0);
  });

  it("si era un intento anterior, no lo pierde: queda por revisar y no se cobra otra vez", async () => {
    const t = preparar();
    await t.iniciar();
    const qr = await emitirQr(t.d, await t.orden());
    t.falso.pagar(INTENTO);
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/revisión/) });
    expect(t.so).toMatchObject({ state: "draft", reference: `mock:${qr.transactionId}` });
    expect(t.revisar()).toHaveLength(1);
  });
});

describe("5. C3: aviso de pago", () => {
  it.each(["GET", "POST"] as const)("%s con firma válida confirma tras consultar, y la nota lleva su marca", async (metodo) => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    expect((await avisar(INTENTO, { metodo })).status).toBe(200);
    expect(t.so.state).toBe("sale");
    expect(t.notas().at(-1)).toMatch(/^Pago con tarjeta confirmado \(libelula\) por Bs 69\.60/);
    expect(t.notas().at(-1)).toContain(`[pago:libelula:${INTENTO}]`);
    expect(alertas()).toHaveLength(0);
  });

  it("funciona con «/» en la referencia", async () => {
    const ref = "WEB/2026/7";
    const t = preparar({ name: ref });
    await t.iniciar();
    const intento = "s.WEB:2026:7.6960.20261230";
    t.falso.pagar(intento);
    expect((await avisar(intento)).status).toBe(200);
    expect(t.so.state).toBe("sale");
  });

  it.each([
    ["firma falsa", INTENTO, "0".repeat(64)],
    ["firma vacía", INTENTO, ""],
    ["intento ilegible", "%E0%A4%A", "0".repeat(64)],
  ])("con %s responde 401 sin llamar a nadie", async (_, intento, firma) => {
    const t = preparar();
    const req = new Request("https://staging.walisuma.test/x");
    expect((await avisoGet(req, { params: Promise.resolve({ intento, firma }) })).status).toBe(401);
    expect(t.falso.llamadas).toHaveLength(0);
    expect(t.odoo.llamadas).toHaveLength(0);
    expect(alertas()).toHaveLength(0);
  });

  it("nunca confirma sin que la consulta lo ratifique: responde 503 para que se reintente", async () => {
    const t = preparar();
    await t.iniciar();
    expect((await avisar(INTENTO)).status).toBe(503);
    expect(t.so.state).toBe("draft");
    expect(alertas()).toHaveLength(0);
  });

  it("no se queda con un «pendiente» leído segundos antes", async () => {
    const t = preparar();
    await t.iniciar();
    await consultarEstado(t.d, REF);
    t.falso.pagar(INTENTO);
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("sale");
  });

  it.each([
    ["Libélula", (t: ReturnType<typeof preparar>) => void (t.falso.proxima = () => new Response("no", { status: 500 }))],
    ["Odoo", (t: ReturnType<typeof preparar>) => void t.fallas.add("sale.order.action_confirm")],
  ])("si falla %s responde 5xx y deja la señal", async (_, romper) => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    romper(t);
    expect((await avisar(INTENTO)).status).toBe(503);
    expect(alertas()).toMatchObject([{ alerta: "aviso_pago_fallido", motivo: "error_al_procesar", proveedor: "libelula", ref: REF, tx: INTENTO }]);
    t.fallas.clear();
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("sale");
  });

  it("limita por intento y por dirección", async () => {
    const t = preparar();
    await t.iniciar();
    const estados = [];
    for (let i = 0; i < 11; i++) estados.push((await avisar(INTENTO, { ip: `10.0.0.${i}` })).status);
    expect(estados.slice(0, 10).every((s) => s === 503)).toBe(true);
    expect(estados[10]).toBe(429);
    for (let i = 0; i < 60; i++) await avisar(INTENTO, { firma: "0", ip: "10.1.1.1" });
    expect((await avisar(INTENTO, { firma: "0", ip: "10.1.1.1" })).status).toBe(429);
  });

  it("un tercero no agota el cupo de Libélula con firmas falsas desde su dirección", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    for (let i = 0; i < 70; i++) await avisar(INTENTO, { firma: "0", ip: "10.1.1.1" });
    expect((await avisar(INTENTO, { ip: "10.1.1.1" })).status).toBe(200);
  });

  it("con Odoo lento y un sondeo viejo en curso, el aviso confirma igual el pago que ya vio", async () => {
    const t = preparar();
    await t.iniciar();
    t.pasarTiempo();
    const vieja = Response.json({ error: 0, datos: { ...t.falso.deudas.get(INTENTO)! } });
    let soltar = () => {};
    t.falso.proxima = () => new Promise((r) => (soltar = () => r(vieja)));
    const lenta = t.tarjeta.getStatus(INTENTO);
    t.falso.pagar(INTENTO);
    const leer = t.d.commerce.getOrder.bind(t.d.commerce);
    t.d.commerce.getOrder = async (ref) => {
      t.pasarTiempo(10_000);
      soltar();
      return leer(ref);
    };
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("sale");
    await lenta;
  });

  it("si la segunda lectura no ve el pago, no responde «recibido»", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    t.tarjeta.getStatus = async (tx) => ({ transactionId: tx, status: "pending" });
    expect((await avisar(INTENTO)).status).toBe(503);
  });

  it("un aviso repetido tras anular la orden confirmada avisa una sola vez", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    await avisar(INTENTO);
    await avisar(INTENTO);
    expect(t.revisar()).toHaveLength(0);
    t.so.state = "cancel";
    for (let i = 0; i < 2; i++) expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.revisar()).toHaveLength(1);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", motivo: "orden_anulada" }]);
  });
});

describe("6. C2: un pago por otro monto o en otra moneda se registra", () => {
  it.each([
    ["otro monto", { valor_total: 50 }, "Bs 50.00 (solicitado: Bs 69.60)"],
    ["otra moneda", { moneda: "USD" }, "(solicitado: Bs 69.60)"],
  ])("%s: no confirma, avisa y el cliente ve «en revisión»", async (_, cambio, texto) => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    Object.assign(t.falso.deudas.get(INTENTO)!, cambio);
    t.pasarTiempo();
    const j = await (await verPedido(...solicitud(""))).json();
    expect(j).toMatchObject({ status: "pending_payment", payment: { status: "review" } });
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("draft");
    expect(t.revisar()).toHaveLength(1);
    expect(t.revisar()[0]).toContain(texto);
    expect(alertas()).toMatchObject([{ alerta: "pago_revisar", motivo: "monto_distinto" }]);
    await expect(t.iniciar()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/revisión/) });
  });

  it("`inReview` con montos iguales tampoco confirma", async () => {
    const t = preparar();
    await t.iniciar();
    t.tarjeta.getStatus = async (tx) => ({ transactionId: tx, status: "pending", inReview: true, amountBob: 69.6, requestedBob: 69.6 });
    expect((await consultarEstado(t.d, REF)).enRevision).toBe(true);
    expect(t.so.state).toBe("draft");
  });

  it("el mismo identificador en otro proveedor no confirma la orden", async () => {
    const t = preparar({ reference: `mock:${INTENTO}` });
    t.falso.deudas.set(INTENTO, { identificador: INTENTO, valor_total: 69.6, moneda: "BOB", pagado: true, deuda_expirada: false, fecha_pago: null, forma_pago: "", url_pasarela_pagos: "" });
    expect(await procesarEvento(t.d, { transactionId: INTENTO, orderRef: REF, status: "paid" }, t.tarjeta)).toBeNull();
    expect(t.so.state).toBe("draft");
    expect(alertas()).toMatchObject([{ motivo: "no_vigente" }]);
  });
});

describe("7. C4: el sondeo no castiga a Libélula", () => {
  it("reutiliza el estado unos segundos y une las consultas simultáneas", async () => {
    const t = preparar();
    await t.iniciar();
    t.pasarTiempo();
    const antes = t.falso.llamadas.length;
    await Promise.all([1, 2, 3].map(() => t.tarjeta.getStatus(INTENTO)));
    await t.tarjeta.getStatus(INTENTO);
    expect(t.falso.llamadas).toHaveLength(antes + 1);
    t.pasarTiempo();
    await t.tarjeta.getStatus(INTENTO);
    expect(t.falso.llamadas).toHaveLength(antes + 2);
  });

  it("no recuerda una falla como si fuera un estado", async () => {
    const t = preparar();
    await t.iniciar();
    t.pasarTiempo();
    t.falso.proxima = () => new Response("no", { status: 500 });
    await expect(t.tarjeta.getStatus(INTENTO)).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/no vuelva a pagar/i) });
    expect((await t.tarjeta.getStatus(INTENTO)).status).toBe("pending");
  });

  it("una consulta lenta anterior al pago no tapa el pago ya visto", async () => {
    const t = preparar();
    await t.iniciar();
    t.pasarTiempo();
    let soltar = () => {};
    const vieja = Response.json({ error: 0, datos: { ...t.falso.deudas.get(INTENTO)! } });
    t.falso.proxima = () => new Promise((r) => (soltar = () => r(vieja)));
    const lenta = t.tarjeta.getStatus(INTENTO);
    t.falso.pagar(INTENTO);
    expect((await t.tarjeta.consultarAhora(INTENTO)).status).toBe("paid");
    soltar();
    await lenta;
    expect((await t.tarjeta.getStatus(INTENTO)).status).toBe("paid");
  });

  it("tras tres fallas seguidas corta 30 s y después vuelve a probar", async () => {
    const t = preparar();
    await t.iniciar();
    t.pasarTiempo();
    for (let i = 0; i < 3; i++) {
      t.falso.proxima = () => new Response("no", { status: 500 });
      await expect(t.tarjeta.getStatus(INTENTO)).rejects.toMatchObject({ codigo: "HTTP" });
    }
    const antes = t.falso.llamadas.length;
    await expect(t.tarjeta.getStatus(INTENTO)).rejects.toMatchObject({ status: 503, codigo: "EN_PAUSA" });
    expect(t.falso.llamadas).toHaveLength(antes);
    t.pasarTiempo(30_001);
    expect((await t.tarjeta.getStatus(INTENTO)).status).toBe("pending");
  });

  it("rechazos o caídas al registrar no frenan la consulta, y un aviso auténtico pasa aun en pausa", async () => {
    const t = preparar();
    await t.iniciar();
    const otro = { orderRef: "S00099", amountBob: 1, email: "x@y.bo", expiresInMinutes: 30, siteUrl: "https://x.test" };
    for (const status of [400, 400, 400, 500, 500, 500]) {
      t.falso.proxima = () => new Response("no", { status });
      await expect(t.tarjeta.crearCobro(otro)).rejects.toMatchObject({ codigo: status === 400 ? "HTTP_RECHAZO" : "HTTP" });
    }
    await expect(t.tarjeta.crearCobro(otro)).rejects.toMatchObject({ codigo: "EN_PAUSA" });
    t.pasarTiempo();
    expect((await t.tarjeta.getStatus(INTENTO)).status).toBe("pending");
    t.pasarTiempo();
    for (let i = 0; i < 3; i++) {
      t.falso.proxima = () => new Response("no", { status: 500 });
      await t.tarjeta.getStatus(INTENTO).catch(() => {});
    }
    await expect(t.tarjeta.getStatus(INTENTO)).rejects.toMatchObject({ codigo: "EN_PAUSA" });
    t.falso.pagar(INTENTO);
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(t.so.state).toBe("sale");
  });

  it("no deja la firma del aviso en el registro si la pasarela la repite", async () => {
    const t = preparar();
    t.falso.proxima = () => Response.json({ error: 1, mensaje: `callback ${rutaAviso(INTENTO, SECRETO)} inválido` });
    await t.iniciar().catch(() => {});
    expect(lineas.join()).toContain("[firma]");
  });

  it("fallas aisladas entre respuestas buenas no provocan la pausa", async () => {
    const t = preparar();
    await t.iniciar();
    for (let i = 0; i < 4; i++) {
      t.pasarTiempo();
      t.falso.proxima = () => new Response("no", { status: 500 });
      await expect(t.tarjeta.getStatus(INTENTO)).rejects.toMatchObject({ codigo: "HTTP" });
      expect((await t.tarjeta.getStatus(INTENTO)).status).toBe("pending");
    }
  });

  it("crear un cobro tiene un plazo total, aunque sean varias llamadas", async () => {
    const colgar: typeof fetch = (_u, init) => new Promise((_r, no) => init?.signal?.addEventListener("abort", () => no(init.signal!.reason)));
    const falso = new LibelulaFalso(APPKEY);
    // El registro responde y se cuelga la consulta final: el plazo es del conjunto.
    const lento: typeof fetch = (u, init) => (String(u).endsWith("/registrar") ? falso.fetch(u, init) : colgar(u, init));
    const p = new LibelulaClient({ appkey: APPKEY, secretoAviso: SECRETO, ambiente: "staging", fetch: lento, reloj: () => AHORA, timeoutMs: 60_000, plazoMs: 30 });
    await expect(p.crearCobro({ orderRef: REF, amountBob: 1, email: "a@b.bo", expiresInMinutes: 30, siteUrl: "https://x.test" })).rejects.toMatchObject({ codigo: "SIN_RESPUESTA" });
  });
});

describe("8. página del pedido", () => {
  it("con la tarjeta encendida la API dice si está disponible o ya iniciada", async () => {
    const t = preparar();
    await emitirQr(t.d, await t.orden());
    expect((await (await verPedido(...solicitud(""))).json()).card).toBe("available");
    await t.iniciar();
    expect((await (await verPedido(...solicitud(""))).json()).card).toBe("current");
  });

  it("la política de contenido no se amplió hacia la pasarela", async () => {
    const { default: next } = await import("@/next.config");
    const csp = JSON.stringify(await next.headers!());
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/libelula|todotix/);
  });
});

describe("9. dos confirmaciones a la vez", () => {
  /** Otra solicitud confirma justo antes: el Odoo real rechaza la segunda confirmación. */
  function carrera(t: ReturnType<typeof preparar>, nota: string | null) {
    const original = t.d.commerce.markPaid.bind(t.d.commerce);
    t.d.commerce.markPaid = async (ref, p) => {
      const llamar = OdooClient.prototype.call;
      vi.spyOn(OdooClient.prototype, "call").mockImplementation(function (this: OdooClient, ...a: Parameters<typeof llamar>) {
        if (a[1] === "action_confirm") {
          t.so.state = "sale";
          if (nota) (t.bd["mail.message"] ??= []).push({ id: 900, model: "sale.order", res_id: 12, body: nota });
        }
        return llamar.apply(this, a);
      } as typeof llamar);
      return original(ref, p);
    };
  }

  it("con el mismo pago, la segunda ve la orden pagada, sin error ni alerta", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    carrera(t, `Pago con tarjeta confirmado [pago:libelula:${INTENTO}]`);
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(alertas()).toHaveLength(0);
  });

  it("si la confirmó otra persona, el pago queda por revisar", async () => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagar(INTENTO);
    carrera(t, null);
    expect((await avisar(INTENTO)).status).toBe(200);
    expect(alertas()).toMatchObject([{ motivo: "orden_ya_confirmada" }]);
  });
});
