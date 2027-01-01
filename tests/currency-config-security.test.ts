import { describe, expect, it } from "vitest";
import { construirConfig } from "@/lib/config";
import { formatoBob, formatoRangoUsd, formatoUsd, usdABob } from "@/lib/currency";
import { limitar } from "@/lib/http";
import { ipCliente, permitir } from "@/lib/security/rate-limit";
import { tokenOrden, tokenOrdenValido } from "@/lib/security/token";

describe("moneda", () => {
  it("convierte USD a BOB con centavos exactos", () => {
    expect(usdABob(165, 6.96)).toBe(1148.4);
    expect(usdABob(0.1, 6.96)).toBe(0.7);
    expect(usdABob(19.99, 6.97)).toBe(139.33);
  });

  it("rechaza montos o tasas inválidos", () => {
    expect(() => usdABob(-1, 6.96)).toThrow(RangeError);
    expect(() => usdABob(10, 0)).toThrow(RangeError);
  });

  it("formatea montos", () => {
    expect(formatoUsd(165)).toBe("$165");
    expect(formatoBob(1148.4)).toMatch(/^Bs 1[.,]?148,40$/);
    expect(formatoRangoUsd(5, 5)).toBe("$5");
    expect(formatoRangoUsd(5, 9)).toBe("$5 – $9");
  });
});

describe("configuración", () => {
  const secreto = "x".repeat(40);

  it("aplica valores por defecto seguros en local", () => {
    const c = construirConfig({});
    expect(c.COMMERCE_PROVIDER).toBe("seed");
    expect(c.exchangeRateSource).toBe("fixed");
    expect(c.EXCHANGE_RATE_USD_BOB).toBe(6.96);
    expect(c.SHIPPING_METHODS.length).toBeGreaterThan(0);
  });

  it("exige credenciales de Odoo y fuente de tasa odoo por defecto", () => {
    expect(() => construirConfig({ COMMERCE_PROVIDER: "odoo" })).toThrow(/ODOO_URL/);
    const c = construirConfig({
      COMMERCE_PROVIDER: "odoo",
      ODOO_URL: "https://erp.example.com",
      ODOO_DB: "walisuma",
      ODOO_API_KEY: "k".repeat(40),
    });
    expect(c.exchangeRateSource).toBe("odoo");
    expect(() =>
      construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://e.com", ODOO_DB: "d", ODOO_API_KEY: "k".repeat(40), ODOO_PROTOCOL: "jsonrpc" }),
    ).toThrow(/ODOO_LOGIN/);
  });

  it("prohíbe el pago simulado en producción y exige el secreto de órdenes", () => {
    expect(() => construirConfig({ APP_ENV: "staging" })).toThrow(/ORDER_TOKEN_SECRET/);
    expect(() => construirConfig({ APP_ENV: "production", ORDER_TOKEN_SECRET: secreto })).toThrow(/simulado/);
    const odoo = { COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://e.com", ODOO_DB: "d", ODOO_API_KEY: "k".repeat(40) };
    expect(
      construirConfig({ APP_ENV: "production", ORDER_TOKEN_SECRET: secreto, PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: "true", TURNSTILE_DISABLED_IN_PRODUCTION: "true", ...odoo }).APP_ENV,
    ).toBe("production");
  });

  it("prohíbe la tasa fija en producción y valida la antigüedad máxima de la tasa", () => {
    const prod = { APP_ENV: "production", ORDER_TOKEN_SECRET: secreto, PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: "true", TURNSTILE_DISABLED_IN_PRODUCTION: "true" };
    const odoo = { COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://e.com", ODOO_DB: "d", ODOO_API_KEY: "k".repeat(40) };
    expect(() => construirConfig(prod)).toThrow(/tasa fija está prohibida/);
    expect(() => construirConfig({ ...prod, ...odoo, EXCHANGE_RATE_SOURCE: "fixed" })).toThrow(/EXCHANGE_RATE_SOURCE/);
    expect(construirConfig({ ...prod, ...odoo }).exchangeRateSource).toBe("odoo");
    // Fuera de producción la tasa fija sigue disponible (staging con catálogo semilla).
    expect(construirConfig({ APP_ENV: "staging", ORDER_TOKEN_SECRET: secreto }).exchangeRateSource).toBe("fixed");
    expect(construirConfig({}).EXCHANGE_RATE_MAX_AGE_DAYS).toBe(4);
    expect(construirConfig({ EXCHANGE_RATE_MAX_AGE_DAYS: "7" }).EXCHANGE_RATE_MAX_AGE_DAYS).toBe(7);
    expect(() => construirConfig({ EXCHANGE_RATE_MAX_AGE_DAYS: "30" })).toThrow(/EXCHANGE_RATE_MAX_AGE_DAYS/);
    expect(() => construirConfig({ EXCHANGE_RATE_MAX_AGE_DAYS: "-1" })).toThrow(/EXCHANGE_RATE_MAX_AGE_DAYS/);
  });

  it("valida SHIPPING_METHODS", () => {
    expect(() => construirConfig({ SHIPPING_METHODS: "no-json" })).toThrow(/SHIPPING_METHODS/);
    const c = construirConfig({ SHIPPING_METHODS: JSON.stringify([{ id: "dhl", label: "DHL", priceUsd: 30 }]) });
    expect(c.SHIPPING_METHODS).toEqual([{ id: "dhl", label: "DHL", priceUsd: 30 }]);
  });
});

describe("seguridad", () => {
  it("firma y verifica el token de orden", () => {
    const t = tokenOrden("S00012", "secreto-de-prueba", { diasVigencia: 30 });
    expect(t).toMatch(/^v2\.[0-9a-z]+\.[A-Za-z0-9_-]{32}$/);
    expect(tokenOrdenValido("S00012", t, "secreto-de-prueba")).toBe(true);
    expect(tokenOrdenValido("S00013", t, "secreto-de-prueba")).toBe(false);
    expect(tokenOrdenValido("S00012", null, "secreto-de-prueba")).toBe(false);
    expect(tokenOrdenValido("S00012", t, "otro")).toBe(false);
    expect(tokenOrdenValido("S00012", t.replace(/.$/, t.endsWith("A") ? "B" : "A"), "secreto-de-prueba")).toBe(false);
  });

  it("el token de orden vence y su vencimiento no se puede alargar", () => {
    const ahora = Date.UTC(2026, 11, 30);
    const t = tokenOrden("S00012", "s", { diasVigencia: 30, ahora });
    const dia = 86_400_000;
    expect(tokenOrdenValido("S00012", t, "s", ahora + 30 * dia)).toBe(true);
    expect(tokenOrdenValido("S00012", t, "s", ahora + 30 * dia + 1000)).toBe(false);
    // Cambiar el vencimiento invalida la firma.
    const [v, vence, f] = t.split(".");
    const alargado = `${v}.${(parseInt(vence, 36) + 365 * 86_400).toString(36)}.${f}`;
    expect(tokenOrdenValido("S00012", alargado, "s", ahora)).toBe(false);
    expect(() => tokenOrden("S00012", "s", { diasVigencia: 0 })).toThrow(RangeError);
    // Otro prefijo de versión con la misma firma no vale.
    expect(tokenOrdenValido("S00012", t.replace(/^v2\./, "v3."), "s", ahora)).toBe(false);
  });

  it("rechaza los tokens v1 sin vencimiento y los mal formados", async () => {
    const { createHmac } = await import("node:crypto");
    const v1 = createHmac("sha256", "s").update("orden:S00012").digest("base64url").slice(0, 32);
    expect(tokenOrdenValido("S00012", v1, "s")).toBe(false);
    for (const t of ["", "v2", "v2..", "v2.zz.", "v1.abc.".padEnd(39, "x"), `v2.${"z".repeat(11)}.${"x".repeat(32)}`, `v2.abc.${"x".repeat(31)}`, "v2.ABC." + "x".repeat(32), "x".repeat(65)]) {
      expect(tokenOrdenValido("S00012", t, "s")).toBe(false);
    }
  });

  it("ORDER_TOKEN_TTL_DAYS tiene 30 días por defecto y un rango acotado", () => {
    expect(construirConfig({}).ORDER_TOKEN_TTL_DAYS).toBe(30);
    expect(construirConfig({ ORDER_TOKEN_TTL_DAYS: "7" }).ORDER_TOKEN_TTL_DAYS).toBe(7);
    expect(() => construirConfig({ ORDER_TOKEN_TTL_DAYS: "0" })).toThrow(/ORDER_TOKEN_TTL_DAYS/);
    expect(() => construirConfig({ ORDER_TOKEN_TTL_DAYS: "366" })).toThrow(/ORDER_TOKEN_TTL_DAYS/);
  });

  it("limita solicitudes por ventana", () => {
    const k = `prueba-${Math.random()}`;
    expect(permitir(k, 2, 1000, 0)).toBe(true);
    expect(permitir(k, 2, 1000, 10)).toBe(true);
    expect(permitir(k, 2, 1000, 20)).toBe(false);
    expect(permitir(k, 2, 1000, 1500)).toBe(true);
  });

  it("obtiene la IP del cliente", () => {
    expect(ipCliente(new Headers({ "x-forwarded-for": "200.87.1.1" }))).toBe("200.87.1.1");
    expect(ipCliente(new Headers())).toBe("desconocida");
    expect(ipCliente(new Headers({ "x-forwarded-for": "203.0.113.1,  200.87.1.1 " }))).toBe("200.87.1.1");
    expect(ipCliente(new Headers({ "x-forwarded-for": "203.0.113.1," }))).toBe("desconocida");
    expect(ipCliente(new Headers({ "x-forwarded-for": "%eth0" }))).toBe("desconocida");
  });

  it.each([
    ["2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:1:2:3:4", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::ffff:200.87.1.1", "200.87.1.1"],
    ["::ffff:c857:101", "200.87.1.1"],
    ["::FFFF:C857:0101", "200.87.1.1"],
    ["0:0:0:0:0:ffff:200.87.1.1", "200.87.1.1"],
    ["0:0:0:0:0:ffff:c857:101", "200.87.1.1"],
    ["::200.87.1.1", "0:0:0:0::/64"],
    ["::ffff:0:200.87.1.1", "0:0:0:0::/64"],
    ["1::5:6:7:200.87.1.1", "1:0:0:5::/64"],
    ["2001:db8:1:2:3:4:200.87.1.1", "2001:db8:1:2::/64"],
    ["2001:db8::", "2001:db8:0:0::/64"],
    ["::", "0:0:0:0::/64"],
    ["1:2:3:4:5:6::7%a:b:c:d", "1:2:3:4::/64"],
    ["::ffff:1.2.3.4%1.2.3.4", "1.2.3.4"],
    ["::ffff:1.2.3.4%eth0", "1.2.3.4"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::ffff:c857:101%eth0", "200.87.1.1"],
  ])("agrupa IPv6 por red /64: %s", (ip, esperado) => {
    expect(ipCliente(new Headers({ "x-forwarded-for": ip }))).toBe(esperado);
  });

  it("no lanza ante un identificador de zona con varios separadores", () => {
    expect(() => ipCliente(new Headers({ "x-forwarded-for": "1:2:3:4:5:6::7%a:b:c:d" }))).not.toThrow();
  });

  it("no deja evadir el límite enviando un X-Forwarded-For propio", () => {
    // Cloud Run agrega la IP real al final de lo que haya enviado el visitante.
    const ambito = `evasion-${Math.random()}`;
    const solicitud = (falsa: string) =>
      new Request("https://walisuma.test/", { headers: { "x-forwarded-for": `${falsa}, 200.87.1.1` } });
    expect(limitar(solicitud("203.0.113.1"), ambito, 2, 60_000)).toBe(true);
    expect(limitar(solicitud("203.0.113.2"), ambito, 2, 60_000)).toBe(true);
    expect(limitar(solicitud("203.0.113.3"), ambito, 2, 60_000)).toBe(false);
  });

  it("una IPv4 y su forma mapeada comparten el límite", () => {
    const ambito = `mapeada-${Math.random()}`;
    const solicitud = (ip: string) => new Request("https://walisuma.test/", { headers: { "x-forwarded-for": ip } });
    expect(limitar(solicitud("200.87.1.1"), ambito, 2, 60_000)).toBe(true);
    expect(limitar(solicitud("::ffff:c857:101"), ambito, 2, 60_000)).toBe(true);
    expect(limitar(solicitud("0:0:0:0:0:ffff:200.87.1.1"), ambito, 2, 60_000)).toBe(false);
  });
});
