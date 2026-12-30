import { describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import type { ExchangeRate } from "@/lib/commerce/types";
import { emitirQr, iniciarCheckout, type Dependencias } from "@/lib/checkout/servicio";
import { construirConfig } from "@/lib/config";
import { MENSAJE_TASA_VENCIDA, diasDesde, fechaBolivia, fechaCorta, vigenciaTasa } from "@/lib/currency";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { MockQrProvider } from "@/lib/payments/mock";
import { bdEjemplo, crearOdooFalso, type Bd } from "./odoo-falso";

const CLAVE = "clave-api-de-prueba-0123456789";

function proveedor(o: { ahora: string; bd?: Bd; protocol?: "json2" | "jsonrpc"; extra?: Record<string, string> }) {
  const falso = crearOdooFalso(o.bd ?? bdEjemplo());
  const c = new OdooClient({
    url: "https://erp.walisuma.test",
    db: "walisuma",
    apiKey: CLAVE,
    login: "api@walisuma.bo",
    protocol: o.protocol ?? "json2",
    fetchImpl: falso.fetchImpl,
  });
  const config = construirConfig({ COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE, ...o.extra });
  return { p: new OdooCommerceProvider(config, c, () => new Date(o.ahora)), ...falso };
}

describe("fechas y vigencia de la tasa (hora de Bolivia, UTC−4)", () => {
  it("usa el día civil de Bolivia, no el de UTC", () => {
    expect(fechaBolivia(new Date("2026-12-30T03:59:00Z"))).toBe("2026-12-29");
    expect(fechaBolivia(new Date("2026-12-30T04:00:00Z"))).toBe("2026-12-30");
    expect(diasDesde("2026-12-28", new Date("2026-12-30T03:00:00Z"))).toBe(1);
    expect(fechaCorta("2026-12-29")).toBe("29/12/2026");
  });

  it("admite hasta el máximo de días y vence después; sin fecha o con fecha inválida, vencida", () => {
    const viernes = "2026-12-24";
    expect(vigenciaTasa(viernes, new Date("2026-12-28T15:00:00Z"), 4)).toEqual({ antiguedadDias: 4, vencida: false });
    expect(vigenciaTasa(viernes, new Date("2026-12-29T15:00:00Z"), 4)).toEqual({ antiguedadDias: 5, vencida: true });
    expect(vigenciaTasa("2026-12-24 00:00:00", new Date("2026-12-24T15:00:00Z"), 0)).toEqual({ antiguedadDias: 0, vencida: false });
    expect(vigenciaTasa(null, new Date(), 4).vencida).toBe(true);
    expect(vigenciaTasa("24/12/2026", new Date(), 4).vencida).toBe(true);
    expect(vigenciaTasa("2027-01-05", new Date("2026-12-29T15:00:00Z"), 4).vencida).toBe(true);
  });
});

describe("tasa desde Odoo (res.currency.rate)", () => {
  it.each(["json2", "jsonrpc"] as const)("%s: toma la última tasa vigente a hoy y su fecha", async (protocol) => {
    const { p, llamadas } = proveedor({ ahora: "2026-12-15T15:00:00Z", protocol });
    const t = await p.getExchangeRate();
    expect(t).toMatchObject({ source: "odoo", effectiveDate: "2026-12-14", stale: false });
    expect(t.usdToBob).toBeCloseTo(6.96, 2);
    // La tasa del 16/12 (publicada la víspera) todavía no rige el 15/12.
    const consulta = llamadas.find((l) => l.model === "res.currency.rate");
    expect(JSON.stringify(consulta?.body)).toContain("2026-12-15");
  });

  it("cobra el valor de la misma tasa cuya fecha informa, aunque res.currency diga otra cosa", async () => {
    const bd = bdEjemplo();
    bd["res.currency"][1].rate = 0.1; // campo calculado por Odoo con la fecha del usuario técnico (10 Bs/USD)
    const el15 = await proveedor({ ahora: "2026-12-15T15:00:00Z", bd }).p.getExchangeRate();
    expect(el15.effectiveDate).toBe("2026-12-14");
    expect(el15.usdToBob).toBeCloseTo(1 / 0.143678, 6);
    // 23:30 del 15 en La Paz (ya 16 en UTC): aún rige la tasa del 14.
    expect((await proveedor({ ahora: "2026-12-16T03:30:00Z", bd }).p.getExchangeRate()).effectiveDate).toBe("2026-12-14");
    const el16 = await proveedor({ ahora: "2026-12-16T12:00:00Z", bd }).p.getExchangeRate();
    expect(el16).toMatchObject({ effectiveDate: "2026-12-16", stale: false });
    expect(el16.usdToBob).toBeCloseTo(1 / 0.143884, 6);
  });

  it("una tasa reciente de BOB no disimula una de USD vencida", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bd = bdEjemplo();
    bd["res.currency.rate"].push({ id: 8, currency_id: [1, "BOB"], name: "2026-12-30", rate: 1, company_id: false });
    expect(await proveedor({ ahora: "2026-12-30T15:00:00Z", bd }).p.getExchangeRate()).toMatchObject({ effectiveDate: "2026-12-16", stale: true });
    aviso.mockRestore();
  });

  it("marca vencida la tasa más antigua que EXCHANGE_RATE_MAX_AGE_DAYS y avisa en el registro", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bd = bdEjemplo();
    bd["res.currency.rate"] = bd["res.currency.rate"].filter((r) => r.name === "2026-12-11");
    expect((await proveedor({ ahora: "2026-12-15T15:00:00Z", bd }).p.getExchangeRate()).stale).toBe(false);
    const vencida = await proveedor({ ahora: "2026-12-16T15:00:00Z", bd }).p.getExchangeRate();
    expect(vencida).toMatchObject({ effectiveDate: "2026-12-11", stale: true });
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("Tipo de cambio de Odoo vencido"));
    expect((await proveedor({ ahora: "2026-12-16T15:00:00Z", bd, extra: { EXCHANGE_RATE_MAX_AGE_DAYS: "5" } }).p.getExchangeRate()).stale).toBe(false);
    aviso.mockRestore();
  });

  it("sin tasas registradas, la tasa está vencida", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bd = bdEjemplo();
    bd["res.currency.rate"] = [];
    expect(await proveedor({ ahora: "2026-12-15T15:00:00Z", bd }).p.getExchangeRate()).toMatchObject({ effectiveDate: null, stale: true });
    aviso.mockRestore();
  });

  it("con ODOO_COMPANY_ID ignora las tasas de otras compañías", async () => {
    const bd = bdEjemplo();
    bd["res.currency.rate"].push({ id: 9, currency_id: [2, "USD"], name: "2026-12-15", rate: 0.15, company_id: 2 });
    expect((await proveedor({ ahora: "2026-12-15T15:00:00Z", bd }).p.getExchangeRate()).effectiveDate).toBe("2026-12-15");
    const { p } = proveedor({ ahora: "2026-12-15T15:00:00Z", bd, extra: { ODOO_COMPANY_ID: "1" } });
    expect((await p.getExchangeRate()).effectiveDate).toBe("2026-12-14");
  });

  it("la tasa fija no tiene fecha ni vence", async () => {
    const { p, llamadas } = proveedor({ ahora: "2026-12-15T15:00:00Z", extra: { EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "11.69" } });
    expect(await p.getExchangeRate()).toMatchObject({ usdToBob: 11.69, source: "fixed", effectiveDate: null, stale: false });
    expect(llamadas).toHaveLength(0);
  });
});

describe("cobro con tasa vencida", () => {
  class SemillaConTasa extends SeedCommerceProvider {
    tasa: ExchangeRate = { usdToBob: 11.69, source: "odoo", at: "", effectiveDate: "2026-12-29", stale: false };
    creadas = 0;
    async getExchangeRate() {
      return this.tasa;
    }
    async createOrder(...a: Parameters<SeedCommerceProvider["createOrder"]>) {
      this.creadas++;
      return super.createOrder(...a);
    }
  }

  function deps() {
    const commerce = new SemillaConTasa({ EXCHANGE_RATE_USD_BOB: 6.96 });
    const d: Dependencias = {
      commerce,
      payments: new MockQrProvider("s".repeat(40)),
      catalogo: () => commerce.loadCatalog(),
      envios: [{ id: "recojo", label: "Recojo", priceUsd: 0 }],
      minutosQr: 30,
    };
    return { d, commerce };
  }

  const entrada = {
    items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
    shippingId: "recojo",
    customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
    acceptTerms: true as const,
  };

  it("cobra con la tasa vigente e informa su fecha", async () => {
    const { d } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    expect(qr).toMatchObject({ rate: 11.69, rateDate: "2026-12-29", amountBob: Math.round(orden.total * 11.69 * 100) / 100 });
  });

  it("no crea el pedido ni emite QR si la tasa está vencida", async () => {
    const { d, commerce } = deps();
    commerce.tasa = { ...commerce.tasa, stale: true };
    const crearQr = vi.spyOn(d.payments, "createQr");
    await expect(iniciarCheckout(d, entrada)).rejects.toMatchObject({ status: 503, message: MENSAJE_TASA_VENCIDA });
    expect(commerce.creadas).toBe(0);
    expect(crearQr).not.toHaveBeenCalled();
  });

  it("no regenera el QR de un pedido existente con tasa vencida", async () => {
    const { d, commerce } = deps();
    const { orden } = await iniciarCheckout(d, entrada);
    commerce.tasa = { ...commerce.tasa, stale: true };
    await expect(emitirQr(d, (await commerce.getOrder(orden.ref))!)).rejects.toMatchObject({ status: 503 });
  });
});
