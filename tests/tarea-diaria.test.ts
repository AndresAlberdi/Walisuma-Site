import { createHash } from "node:crypto";
import { SignJWT, UnsecuredJWT, exportJWK, generateKeyPair } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const comercio = vi.hoisted(() => ({ actual: null as unknown }));
vi.mock("@/lib/commerce", () => ({ getCommerce: () => comercio.actual, catalogoCacheado: () => Promise.reject(new Error("no se usa")) }));

import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig, reiniciarConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Tarea diaria con las claves de Google, el vigilante y Odoo simulados: nada sale a la red. */

const CLAVES_GOOGLE = "https://www.googleapis.com/oauth2/v3/certs";
const AUDIENCIA = "https://walisuma-site-abc.run.app";
const CUENTA = "tarea-diaria@proyecto-prueba.iam.gserviceaccount.com";
const VIGILANTE = "https://vigilante.test/ping/secreto-del-vigilante";
const CLAVE_ODOO = "clave-api-de-prueba-0123456789";
// Miércoles 30/12/2026, 06:30 en La Paz.
const MIERCOLES = new Date("2026-12-30T10:30:00Z");

type Par = Awaited<ReturnType<typeof generateKeyPair>>;
let google: Par;
let ajeno: Par;
let jwks: unknown;
const lineas: string[] = [];
const registros = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const alertas = () => registros().filter((r) => "alerta" in r);
const red = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const esVigilante = (url: string) => new URL(url).origin === new URL(VIGILANTE).origin;
const pings = () => red.mock.calls.filter(([u]) => esVigilante(u)).map(([u]) => String(u));
let clavesGoogle: () => Promise<Response>;
let vigilante: () => Promise<Response>;

beforeAll(async () => {
  [google, ajeno] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
  jwks = { keys: [{ ...(await exportJWK(google.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] };
});

beforeEach(() => {
  vi.useFakeTimers({ now: MIERCOLES, toFake: ["Date"] });
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
  clavesGoogle = async () => Response.json(jwks);
  vigilante = async () => new Response("OK");
  red.mockImplementation(async (url) => {
    if (String(url) === CLAVES_GOOGLE) return clavesGoogle();
    if (esVigilante(url)) return vigilante();
    throw new Error("Salida a la red no prevista");
  });
  vi.stubGlobal("fetch", red);
  vi.stubEnv("TAREAS_AUDIENCIA", AUDIENCIA);
  vi.stubEnv("TAREAS_CUENTA", CUENTA);
  vi.stubEnv("VIGILANTE_URL", VIGILANTE);
  reiniciarConfig();
  (globalThis as unknown as { __walisumaLimites?: Map<string, unknown> }).__walisumaLimites?.clear();
  vi.resetModules(); // las claves de Google quedan en memoria del módulo
});
afterEach(() => {
  try {
    expect(lineas.join("\n")).not.toContain("secreto-del-vigilante");
  } finally {
    lineas.length = 0;
    red.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    reiniciarConfig();
  }
});

interface Nota { body: string; date: string; model?: string }
const REVISAR = "<p>REVISAR: la orden está anulada [revisar:manejoqr:c1]</p>";

function odoo(notas: Nota[] = [], protocol: "json2" | "jsonrpc" = "json2") {
  const bd = bdEjemplo();
  bd["mail.message"] = notas.map((n, i) => ({ id: i + 1, model: "sale.order", res_id: 12, ...n }));
  const fallas = new Set<string>();
  const falso = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const c = construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE_ODOO });
  comercio.actual = new OdooCommerceProvider(
    c,
    new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE_ODOO, login: "api", protocol, fetchImpl: falso.fetchImpl }),
  );
  return { fallas, llamadas: falso.llamadas, bd };
}

const ahoraS = () => Math.floor(Date.now() / 1000);
const token = (cambios: Record<string, unknown> = {}, clave: Par = google, cabecera: Record<string, unknown> = {}) =>
  new SignJWT({ iss: "https://accounts.google.com", aud: AUDIENCIA, email: CUENTA, email_verified: true, sub: "1", iat: ahoraS(), exp: ahoraS() + 3600, ...cambios })
    .setProtectedHeader({ alg: "RS256", kid: "k1", ...cabecera })
    .sign(clave.privateKey);

async function correr(autorizacion?: string) {
  const { POST } = await import("@/app/api/tareas/diaria/route");
  return POST(new Request(`${AUDIENCIA}/api/tareas/diaria/`, { method: "POST", headers: autorizacion === undefined ? {} : { authorization: autorizacion } }));
}
const correrBien = async () => correr(`Bearer ${await token()}`);

describe("quién puede ejecutarla", () => {
  it.each(["TAREAS_AUDIENCIA", "TAREAS_CUENTA"])("sin %s no existe", async (variable) => {
    const { llamadas } = odoo();
    vi.stubEnv(variable, "");
    reiniciarConfig();
    expect((await correrBien()).status).toBe(404);
    expect(llamadas).toHaveLength(0);
    expect(red).not.toHaveBeenCalled();
  });

  const invalidos: [string, () => Promise<string | undefined>][] = [
    ["sin token", async () => undefined],
    ["con otro esquema", async () => `Basic ${await token()}`],
    ["con basura", async () => "Bearer no-es-un-token"],
    ["firmado por otra clave", async () => `Bearer ${await token({}, ajeno)}`],
    ["con una clave que Google no publica", async () => `Bearer ${await token({}, google, { kid: "otra" })}`],
    ["sin firma", async () => `Bearer ${new UnsecuredJWT({ iss: "https://accounts.google.com", aud: AUDIENCIA, email: CUENTA, email_verified: true, exp: ahoraS() + 3600 }).encode()}`],
    ["con la firma recortada", async () => `Bearer ${(await token()).replace(/[^.]+$/, "SIGNATURE_REMOVED_BY_GOOGLE")}`],
    ["de otro emisor", async () => `Bearer ${await token({ iss: "https://ajeno.test" })}`],
    ["vencido", async () => `Bearer ${await token({ iat: ahoraS() - 7200, exp: ahoraS() - 3600 })}`],
    ["sin vencimiento", async () => `Bearer ${await token({ exp: undefined })}`],
    ["para otra audiencia", async () => `Bearer ${await token({ aud: "https://otro.run.app" })}`],
    ["sin audiencia", async () => `Bearer ${await token({ aud: undefined })}`],
    ["de otra cuenta", async () => `Bearer ${await token({ email: "ajena@otro.iam.gserviceaccount.com" })}`],
    ["sin cuenta", async () => `Bearer ${await token({ email: undefined })}`],
    ["con el correo sin verificar", async () => `Bearer ${await token({ email_verified: false })}`],
    ["con el correo verificado como texto", async () => `Bearer ${await token({ email_verified: "true" })}`],
  ];
  it.each(invalidos)("%s responde 401 y no hace nada", async (_, autorizacion) => {
    const { llamadas } = odoo();
    const r = await correr(await autorizacion());
    expect([r.status, await r.json()]).toEqual([401, { error: "No autorizado" }]);
    expect(llamadas).toHaveLength(0);
    expect(pings()).toEqual([]);
  });

  it("no acepta un token firmado con la clave pública como secreto (HS256)", async () => {
    odoo();
    const falso = await new SignJWT({ iss: "https://accounts.google.com", aud: AUDIENCIA, email: CUENTA, email_verified: true, exp: ahoraS() + 3600 })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .sign(new TextEncoder().encode(JSON.stringify(jwks).padEnd(64)));
    expect((await correr(`Bearer ${falso}`)).status).toBe(401);
  });

  it("solo acepta RS256, aunque Google publique la clave sin algoritmo", async () => {
    odoo();
    const rs512 = await generateKeyPair("RS512", { extractable: true });
    const publica = await exportJWK(rs512.publicKey);
    clavesGoogle = async () => Response.json({ keys: [{ ...publica, kid: "k1", use: "sig" }] });
    expect((await correr(`Bearer ${await token({}, rs512, { alg: "RS512" })}`)).status).toBe(401);
  });

  it("limita las solicitudes repetidas con un token cualquiera", async () => {
    odoo();
    clavesGoogle = async () => new Response("no", { status: 500 });
    const t = `Bearer ${await token()}`;
    const estados: number[] = [];
    for (let i = 0; i < 31; i++) estados.push((await correr(t)).status);
    expect(estados.slice(0, 30).every((s) => s === 503)).toBe(true);
    expect(estados[30]).toBe(429);
  });

  it.each([
    ["responde error", async () => new Response("no", { status: 500 })],
    ["no hay red", async () => Promise.reject(new TypeError("fetch failed"))],
    ["se agota el tiempo", async () => Promise.reject(new DOMException("tiempo", "TimeoutError"))],
    ["no devuelve claves", async () => Response.json({ otra: 1 })],
  ])("si no se pueden leer las claves de Google (%s), responde 503 y no hace nada", async (_, respuesta) => {
    const { llamadas } = odoo();
    clavesGoogle = respuesta;
    expect((await correrBien()).status).toBe(503);
    expect(llamadas).toHaveLength(0);
    expect(pings()).toEqual([]);
  });

  it("acepta el emisor de Google sin https", async () => {
    odoo();
    expect((await correr(`Bearer ${await token({ iss: "accounts.google.com" })}`)).status).toBe(200);
  });
});

describe("qué hace", () => {
  it.each(["json2", "jsonrpc"] as const)("%s: sin notas recientes avisa que todo está bien", async (protocol) => {
    odoo(
      [
        { body: REVISAR, date: "2026-12-27 10:29:59" }, // más de 72 horas
        { body: REVISAR, date: "2026-12-30 10:00:00", model: "crm.lead" },
        { body: "<p>Pago QR confirmado [pago:manejoqr:c1]</p>", date: "2026-12-30 10:00:00" },
      ],
      protocol,
    );
    expect((await correrBien()).status).toBe(200);
    expect(pings()).toEqual([VIGILANTE]);
  });

  it("con una nota de las últimas 72 horas avisa la falla, sin datos, y no pide reintento", async () => {
    odoo([{ body: REVISAR, date: "2026-12-27 10:30:01" }]);
    expect((await correrBien()).status).toBe(200);
    expect(pings()).toEqual([`${VIGILANTE}/fail`]);
    const init = red.mock.calls.find(([u]) => String(u).endsWith("/fail"))![1];
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init?.body).toBeUndefined();
    expect(registros()).toContainEqual(expect.objectContaining({ message: "Tarea diaria terminada", porRevisar: 1 }));
  });

  it("no poder leer las notas es una falla, nunca «cero pagos»", async () => {
    odoo().fallas.add("mail.message.search_read");
    expect((await correrBien()).status).toBe(503);
    expect(pings()).toEqual([`${VIGILANTE}/fail`]);
  });

  it.each([{}, false, "", null])("una respuesta anómala de Odoo (%j) también es una falla", async (respuesta) => {
    const c = construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE_ODOO });
    comercio.actual = new OdooCommerceProvider(
      c,
      new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE_ODOO, protocol: "json2", fetchImpl: async () => Response.json(respuesta) }),
    );
    expect((await correrBien()).status).toBe(503);
    expect(pings()).toEqual([`${VIGILANTE}/fail`]);
  });

  it("el peor caso termina antes de los 60 s de Cloud Run", async () => {
    odoo();
    const limites = vi.spyOn(AbortSignal, "timeout");
    vigilante = async () => new Response("no", { status: 500 });
    await correrBien();
    const lectura = 30_000; // lo fija la prueba siguiente
    const externos = limites.mock.calls.map(([ms]) => ms).filter((ms) => ms !== 15_000); // sin el límite propio de Odoo
    expect(externos).toHaveLength(3); // claves de Google y dos avisos
    expect(externos.reduce((a, b) => a + b, lectura)).toBeLessThanOrEqual(52_000);
  });

  it("una lectura que no termina se corta y es una falla", async () => {
    vi.useFakeTimers({ now: MIERCOLES, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { ejecutarTareaDiaria } = await import("@/lib/tareas/diaria");
    const fin = ejecutarTareaDiaria({ contarPagosPorRevisar: () => new Promise(() => {}) }, VIGILANTE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await fin).toBe(false);
    expect(pings()).toEqual([`${VIGILANTE}/fail`]);
  });

  it.each([
    ["responde error", async () => new Response("no", { status: 500 })],
    ["no conoce el control", async () => new Response("OK (not found)")],
    ["no responde", async () => Promise.reject(new TypeError(`fetch failed ${VIGILANTE}`))],
  ])("si el vigilante %s, reintenta una vez y termina en 503", async (_, respuesta) => {
    odoo();
    vigilante = respuesta;
    expect((await correrBien()).status).toBe(503);
    expect(pings()).toHaveLength(2);
  });

  it("sin VIGILANTE_URL falla y lo dice", async () => {
    odoo();
    vi.stubEnv("VIGILANTE_URL", "");
    reiniciarConfig();
    expect((await correrBien()).status).toBe(503);
    expect(registros()).toContainEqual(expect.objectContaining({ severity: "ERROR", message: "Falta VIGILANTE_URL para la tarea diaria" }));
  });

  it("solo lee en Odoo", async () => {
    const { llamadas } = odoo([{ body: REVISAR, date: "2026-12-30 10:00:00" }]);
    await correrBien();
    expect(llamadas.map((l) => `${l.model}.${l.method}`)).toEqual(["mail.message.search_read"]);
  });
});

describe("limpieza de pedidos sin pagar", () => {
  const conPedido = () => {
    const { bd, llamadas } = odoo();
    const pedido = { id: 12, name: "S00012", state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"], reference: false, partner_id: [50, "Ana"], date_order: "2026-12-28 10:00:00", write_date: "2026-12-28 10:00:00" };
    bd["sale.order"] = [pedido];
    bd["mail.message"].push({ id: 1, model: "sale.order", res_id: 12, date: "2026-12-28 10:00:00", body: "<p>Datos de esta compra — teléfono: 70000000</p>" });
    return { pedido, llamadas };
  };

  it.each([undefined, "", "false", "0"])("con LIMPIEZA_PEDIDOS=%s la tarea hace lo mismo que antes", async (valor) => {
    vi.stubEnv("LIMPIEZA_PEDIDOS", valor);
    reiniciarConfig();
    const { pedido, llamadas } = conPedido();
    expect((await correrBien()).status).toBe(200);
    expect(llamadas.map((l) => `${l.model}.${l.method}`)).toEqual(["mail.message.search_read"]);
    expect(pings()).toEqual([VIGILANTE]);
    expect(registros()).toEqual([{ severity: "INFO", message: "Tarea diaria terminada", porRevisar: 0 }]);
    expect(pedido.state).toBe("draft");
  });

  it("con LIMPIEZA_PEDIDOS=true la llama con las dependencias reales", async () => {
    vi.stubEnv("LIMPIEZA_PEDIDOS", "true");
    reiniciarConfig();
    const { pedido } = conPedido();
    expect((await correrBien()).status).toBe(200);
    expect(pedido.state).toBe("cancel");
    expect(pings()).toEqual([VIGILANTE]);
  });
});

describe("conciliación de la tarjeta", () => {
  const APPKEY = "llave-de-prueba-ficticia";
  const encender = () => {
    for (const [k, v] of Object.entries({
      SITE_URL: "https://local.walisuma.test", CARD_PAYMENT_PROVIDER: "libelula", LIBELULA_APPKEY: APPKEY, LIBELULA_MODO: "pruebas",
      LIBELULA_AVISO_SECRETO: "secreto-ficticio-de-pruebas-0123456789", LIBELULA_APPKEY_SHA256: createHash("sha256").update(APPKEY).digest("hex"),
    })) vi.stubEnv(k, v);
    reiniciarConfig();
  };
  const libelula = (respuesta: unknown) => {
    const base = red.getMockImplementation()!;
    red.mockImplementation(async (url, init) => (new URL(url).hostname === "api.libelula.bo" ? Response.json(respuesta) : base(url, init)));
  };
  const llamadasLibelula = () => red.mock.calls.filter(([u]) => new URL(u).hostname === "api.libelula.bo");

  it("sin tarjeta, la tarea no llama a Libélula y registra lo mismo que antes", async () => {
    const { llamadas } = odoo();
    expect((await correrBien()).status).toBe(200);
    expect(llamadasLibelula()).toEqual([]);
    expect(llamadas.map((l) => `${l.model}.${l.method}`)).toEqual(["mail.message.search_read"]);
    expect(pings()).toEqual([VIGILANTE]);
    expect(registros()).toEqual([{ severity: "INFO", message: "Tarea diaria terminada", porRevisar: 0 }]);
  });

  it("con tarjeta, la ruta concilia con las dependencias reales", async () => {
    encender();
    odoo();
    libelula({ error: 0, mensaje: "0 pagos encontrados.", datos: [] });
    expect((await correrBien()).status).toBe(200);
    expect(llamadasLibelula().map(([u]) => new URL(u).pathname)).toEqual(["/rest/deuda/consultar_pagos"]);
    expect(pings()).toEqual([VIGILANTE]);
    expect(registros()).toContainEqual({ severity: "INFO", message: "Tarea diaria terminada", porRevisar: 0, conciliadosPorRevisar: 0, sinOrden: 0 });
  });

  it("si la conciliación falla, responde 503, avisa la falla y la limpieza no corre", async () => {
    encender();
    vi.stubEnv("LIMPIEZA_PEDIDOS", "true");
    reiniciarConfig();
    const { llamadas } = odoo();
    libelula({ error: 1, mensaje: "Appkey inválido" });
    expect((await correrBien()).status).toBe(503);
    expect(pings()).toEqual([`${VIGILANTE}/fail`]);
    expect(llamadas.map((l) => `${l.model}.${l.method}`)).toEqual(["mail.message.search_read"]);
  });
});

describe("prueba semanal", () => {
  const LUNES = "2026-12-28T10:30:00Z";

  it("los lunes escribe la señal de prueba, sin datos de un pago", async () => {
    vi.setSystemTime(new Date(LUNES));
    odoo();
    await correrBien();
    expect(alertas()).toEqual([
      { severity: "ERROR", message: "Prueba semanal de la alerta: no hay ningún pago que revisar", alerta: "pago_revisar", motivo: "prueba_semanal" },
    ]);
  });

  it.each([
    ["2026-12-28T03:59:00Z", 0], // domingo 23:59 en La Paz
    ["2026-12-28T04:00:00Z", 1],
    ["2026-12-29T03:59:00Z", 1], // lunes 23:59 en La Paz
    ["2026-12-29T04:00:00Z", 0],
  ])("el día es el de La Paz (%s)", async (fecha, esperadas) => {
    vi.setSystemTime(new Date(fecha));
    odoo();
    await correrBien();
    expect(alertas()).toHaveLength(esperadas);
  });

  it.each(["la lectura", "el aviso"])("no la escribe si falla %s, porque la corrida se va a reintentar", async (falla) => {
    vi.setSystemTime(new Date(LUNES));
    const { fallas } = odoo();
    if (falla === "la lectura") fallas.add("mail.message.search_read");
    else vigilante = async () => new Response("no", { status: 500 });
    expect((await correrBien()).status).toBe(503);
    expect(alertas()).toEqual([]);
  });
});

it("en modo semilla cuenta los pagos sin aplicar de órdenes recientes", async () => {
  const semilla = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const catalogo = await semilla.loadCatalog();
  const p = catalogo.products[0];
  const orden = await semilla.createOrder({
    quote: { lines: [], shipping: null, subtotal: 0, total: 0, currency: "USD", issues: [] } as never,
    customer: { name: p.name, email: "ana@ejemplo.bo", phone: "+591 70000000" },
  });
  const antes = new Date(Date.now() - 1000);
  expect(await semilla.contarPagosPorRevisar(antes)).toBe(0);
  await semilla.recordUnmatchedPayment(orden.ref, { provider: "mock", transactionId: "T1", reason: "monto_distinto" });
  expect(await semilla.contarPagosPorRevisar(antes)).toBe(1);
  expect(await semilla.contarPagosPorRevisar(new Date(Date.now() + 1000))).toBe(0);
});

it.each(["http://vigilante.test/x", "no es una url"])("rechaza VIGILANTE_URL=%s sin mostrarla", (url) => {
  expect(() => construirConfig({ VIGILANTE_URL: url })).toThrow(/VIGILANTE_URL/);
  try {
    construirConfig({ VIGILANTE_URL: url });
  } catch (e) {
    expect((e as Error).message).not.toContain(url);
  }
});
