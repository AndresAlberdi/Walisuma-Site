import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const iniciarCheckout = vi.fn();
const emitirQr = vi.fn();
vi.mock("@/lib/checkout", () => ({ dependencias: () => ({ commerce: { getOrder: async () => ({ ref: "S00012" }) } }) }));
vi.mock("@/lib/checkout/servicio", async (original) => ({
  ...(await original<typeof import("@/lib/checkout/servicio")>()),
  iniciarCheckout: (...a: unknown[]) => iniciarCheckout(...a),
  emitirQr: (...a: unknown[]) => emitirQr(...a),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));

import { GET as leerClave } from "@/app/api/anti-bot/route";
import { POST as checkout } from "@/app/api/checkout/route";
import { POST as nuevoQr } from "@/app/api/pedidos/[ref]/qr/route";
import { CABECERA_ANTI_BOT } from "@/lib/anti-bot";
import { construirConfig, getConfig, reiniciarConfig } from "@/lib/config";
import { CABECERA_TOKEN_PEDIDO } from "@/lib/pedido-token";
import { tokenOrdenDeConfig } from "@/lib/security/token";

const SITIO = "0x4AAAAAAAsitioDePrueba";
const SECRETO = "0x4AAAAAAAsecretoFicticioDePrueba";
const PRUEBA_SITIO = "1x00000000000000000000AA";
const PRUEBA_SECRETO = "1x0000000000000000000000000000000AA";

const cuerpo = {
  items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
  shippingId: "recojo",
  customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
  acceptTerms: true,
};
let ip = 0;
const unico = (t?: string) => (t === "t" ? `t-${++ip}` : t);
const pagar = (crudo?: string, datos: unknown = cuerpo, token = unico(crudo)) =>
  checkout(
    new Request("https://walisuma.test/api/checkout/", {
      method: "POST",
      headers: { "x-forwarded-for": `198.51.100.${++ip}`, ...(token === undefined ? {} : { [CABECERA_ANTI_BOT]: token }) },
      body: JSON.stringify(datos),
    }),
  );
const pedirQr = (crudo?: string, token = unico(crudo)) =>
  nuevoQr(
    new Request("https://walisuma.test/api/pedidos/S00012/qr/", {
      method: "POST",
      headers: {
        "x-forwarded-for": `198.51.100.${++ip}`,
        [CABECERA_TOKEN_PEDIDO]: tokenOrdenDeConfig("S00012", getConfig()),
        ...(token === undefined ? {} : { [CABECERA_ANTI_BOT]: token }),
      },
    }),
    { params: Promise.resolve({ ref: "S00012" }) },
  );

const cloudflare = vi.fn();
const responde = (datos: unknown, status = 200) => cloudflare.mockImplementation(async () => Response.json(datos, { status }));
const enviado = (n = 0) => JSON.parse(cloudflare.mock.calls[n][1].body);

function activar(sitio = SITIO, secreto = SECRETO) {
  vi.stubEnv("TURNSTILE_SITE_KEY", sitio);
  vi.stubEnv("TURNSTILE_SECRET_KEY", secreto);
  reiniciarConfig();
}

beforeEach(() => {
  vi.stubGlobal("fetch", cloudflare);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  iniciarCheckout.mockResolvedValue({ orden: { ref: "S00012", total: 170, currency: "USD" }, qr: { amountBob: 1183.2 } });
  emitirQr.mockResolvedValue({ amountBob: 1183.2 });
  reiniciarConfig();
});
afterEach(() => {
  vi.unstubAllEnvs();
  const memorias = globalThis as unknown as Record<"__walisumaLimites" | "__walisumaTokens", Map<string, unknown> | undefined>;
  memorias.__walisumaLimites?.clear();
  memorias.__walisumaTokens?.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const f of [iniciarCheckout, emitirQr, cloudflare]) f.mockReset();
  reiniciarConfig();
});

describe("anti-bot apagado (sin claves)", () => {
  it("el pago y el QR funcionan como antes, sin llamar a Cloudflare", async () => {
    expect((await pagar()).status).toBe(201);
    expect((await pedirQr()).status).toBe(200);
    expect(cloudflare).not.toHaveBeenCalled();
    expect(await (await leerClave()).json()).toEqual({ siteKey: null });
  });
});

describe("anti-bot activo", () => {
  beforeEach(() => activar());

  it("publica solo la clave del sitio, nunca la secreta", async () => {
    const texto = await (await leerClave()).text();
    expect(JSON.parse(texto)).toEqual({ siteKey: SITIO });
    expect(texto).not.toContain(SECRETO);
  });

  it.each([["ausente", undefined], ["vacío", ""], ["demasiado largo", "x".repeat(2049)]])(
    "con el token %s no crea la orden ni el QR, ni consulta a Cloudflare",
    async (_caso, token) => {
      expect((await pagar(token)).status).toBe(403);
      expect((await pedirQr(token)).status).toBe(403);
      expect(iniciarCheckout).not.toHaveBeenCalled();
      expect(emitirQr).not.toHaveBeenCalled();
      expect(cloudflare).not.toHaveBeenCalled();
    },
  );

  it("con un token válido crea la orden y envía a Cloudflare solo lo necesario", async () => {
    responde({ success: true, action: "checkout" });
    expect((await pagar("token-bueno")).status).toBe(201);
    expect(iniciarCheckout).toHaveBeenCalledTimes(1);
    expect(cloudflare.mock.calls[0][0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(enviado()).toEqual({ secret: SECRETO, response: "token-bueno", idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it("con un token válido emite otro QR", async () => {
    responde({ success: true, action: "qr" });
    expect((await pedirQr("token-bueno")).status).toBe(200);
    expect(emitirQr).toHaveBeenCalledTimes(1);
  });

  it("rechaza un token vencido, repetido o falso", async () => {
    for (const codigo of ["timeout-or-duplicate", "invalid-input-response"]) {
      responde({ success: false, "error-codes": [codigo] });
      expect((await pagar("token-malo")).status, codigo).toBe(403);
    }
    expect(iniciarCheckout).not.toHaveBeenCalled();
  });

  it("no acepta en una API el token obtenido para la otra, ni uno sin acción", async () => {
    responde({ success: true, action: "qr" });
    expect((await pagar("t")).status).toBe(403);
    responde({ success: true });
    expect((await pagar("t")).status).toBe(403);
    responde({ success: true, action: "checkout" });
    expect((await pedirQr("t")).status).toBe(403);
    expect(iniciarCheckout).not.toHaveBeenCalled();
    expect(emitirQr).not.toHaveBeenCalled();
  });

  it("falla cerrada si Cloudflare no responde bien, tras un reintento con la misma clave de idempotencia", async () => {
    const fallas: (() => Promise<Response>)[] = [
      async () => Promise.reject(new Error("sin red")),
      async () => new Response("<html>", { status: 502 }),
      async () => Response.json({ success: true, action: "checkout" }, { status: 500 }),
      async () => Response.json({ success: false, "error-codes": ["internal-error"] }),
    ];
    for (const f of fallas) {
      cloudflare.mockReset().mockImplementation(f);
      expect((await pagar("t")).status).toBe(503);
      expect(cloudflare).toHaveBeenCalledTimes(2);
      expect(enviado(1).idempotency_key).toBe(enviado(0).idempotency_key);
    }
    expect(iniciarCheckout).not.toHaveBeenCalled();
  });

  it("se recupera si el reintento responde", async () => {
    cloudflare.mockRejectedValueOnce(new Error("corte")).mockResolvedValueOnce(Response.json({ success: true, action: "checkout" }));
    expect((await pagar("t")).status).toBe(201);
  });

  it("un secreto mal configurado responde 503 y no se escribe en el registro", async () => {
    responde({ success: false, "error-codes": ["invalid-input-secret"] });
    const r = await pagar("token-privado");
    expect(r.status).toBe(503);
    const registro = vi.mocked(console.log).mock.calls.flat().join("\n") + (await r.text());
    expect(registro).toContain("invalid-input-secret");
    expect(registro).not.toContain(SECRETO);
    expect(registro).not.toContain("token-privado");
  });

  it("un mismo token no crea dos órdenes, aunque Cloudflare apruebe las dos solicitudes simultáneas", async () => {
    responde({ success: true, action: "checkout" });
    const estados = (await Promise.all([pagar("repetido"), pagar("repetido"), pagar("repetido")])).map((r) => r.status);
    expect(estados.sort()).toEqual([201, 403, 403]);
    expect(iniciarCheckout).toHaveBeenCalledTimes(1);
  });

  it("las solicitudes sin token no gastan el cupo de quien comparte la IP", async () => {
    const desde = (token?: string) =>
      checkout(
        new Request("https://walisuma.test/api/checkout/", {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.77", ...(token ? { [CABECERA_ANTI_BOT]: token } : {}) },
          body: JSON.stringify(cuerpo),
        }),
      );
    for (let i = 0; i < 10; i++) expect((await desde()).status).toBe(403);
    responde({ success: true, action: "checkout" });
    expect((await desde("legitimo")).status).toBe(201);
  });

  it("un formulario con datos inválidos no gasta el token", async () => {
    expect((await pagar("t", { ...cuerpo, acceptTerms: false })).status).toBe(422);
    expect(cloudflare).not.toHaveBeenCalled();
  });
});

describe("configuración de Turnstile", () => {
  const produccion = {
    APP_ENV: "production",
    ORDER_TOKEN_SECRET: "s".repeat(40),
    PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: "true",
    COMMERCE_PROVIDER: "odoo",
    ODOO_URL: "https://odoo.test",
    ODOO_DB: "prueba",
    ODOO_API_KEY: "k".repeat(20),
  };

  it("producción no funciona sin anti-bot, salvo en una emergencia declarada y con aviso", async () => {
    expect(() => construirConfig(produccion)).toThrow(/anti-bot es obligatorio/);
    for (const [k, v] of Object.entries({ ...produccion, TURNSTILE_DISABLED_IN_PRODUCTION: "true" })) vi.stubEnv(k, v);
    reiniciarConfig();
    expect((await pagar()).status).toBe(201);
    expect(vi.mocked(console.log).mock.calls.flat().join()).toContain("Anti-bot desactivado en producción");
  });

  it("exige las dos claves o ninguna", () => {
    expect(() => construirConfig({ TURNSTILE_SITE_KEY: SITIO })).toThrow(/van juntas/);
    expect(() => construirConfig({ TURNSTILE_SECRET_KEY: SECRETO })).toThrow(/van juntas/);
    expect(construirConfig({ TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "" }).TURNSTILE_SITE_KEY).toBeUndefined();
  });

  it("prohíbe en producción las claves de prueba, que aprueban a cualquiera", () => {
    expect(construirConfig({ ...produccion, TURNSTILE_SITE_KEY: SITIO, TURNSTILE_SECRET_KEY: SECRETO }).TURNSTILE_SITE_KEY).toBe(SITIO);
    expect(() => construirConfig({ ...produccion, TURNSTILE_SITE_KEY: SITIO, TURNSTILE_SECRET_KEY: PRUEBA_SECRETO })).toThrow(/claves de prueba/);
    expect(() => construirConfig({ ...produccion, TURNSTILE_SITE_KEY: PRUEBA_SITIO, TURNSTILE_SECRET_KEY: SECRETO })).toThrow(/claves de prueba/);
  });

  it("fuera de producción, la clave de prueba funciona aunque Cloudflare no devuelva la acción", async () => {
    activar(PRUEBA_SITIO, PRUEBA_SECRETO);
    responde({ success: true });
    expect((await pagar("XXXX.DUMMY.TOKEN.XXXX")).status).toBe(201);
  });
});
