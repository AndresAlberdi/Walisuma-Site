import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dependencias } from "@/lib/checkout";
import { consultarEstado, emitirQr, iniciarCheckout, MENSAJE_TOPE_PEDIDOS, type Dependencias } from "@/lib/checkout/servicio";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { manejar } from "@/lib/http";
import { OdooClient, OdooError } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { MockQrProvider } from "@/lib/payments/mock";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Tope global de pedidos sin pagar (docs/HOSTING-WALISUMA.md §6.3), con Odoo simulado. */

const CLAVE = "clave-api-de-prueba-0123456789";
const AHORA = new Date("2027-01-04T14:00:00Z");
const HACE_UNA_HORA = new Date(AHORA.getTime() - 3_600_000);
const lineas: string[] = [];
const avisos = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.alerta === "tope_pedidos");

beforeEach(() => {
  vi.useFakeTimers({ now: AHORA, toFake: ["Date"] });
  const g = globalThis as unknown as Record<string, Map<string, unknown> | undefined>;
  g.__walisumaLimites?.clear();
  g.__walisumaOrdenes?.clear();
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
});
afterEach(() => {
  lineas.length = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function preparar(maxPedidosPendientes?: number, protocol: "json2" | "jsonrpc" = "json2") {
  const estado = { falla: "" };
  const falso = crearOdooFalso(bdEjemplo(), { fallar: (m, metodo) => `${m}.${metodo}` === estado.falla });
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", EXCHANGE_RATE_SOURCE: "fixed", ODOO_URL: "https://odoo.test", ODOO_DB: "prueba", ODOO_API_KEY: CLAVE,
    ODOO_CATEGORY_ROOT_ID: "10", ODOO_PRICELIST_ID: "7", ODOO_PROTOCOL: protocol, ODOO_LOGIN: "web@ejemplo.bo",
  });
  const commerce = new OdooCommerceProvider(c, new OdooClient({ url: "https://odoo.test", db: "prueba", apiKey: CLAVE, login: "web@ejemplo.bo", protocol, fetchImpl: falso.fetchImpl }));
  const payments = new MockQrProvider("s".repeat(40), Date.now);
  const d: Dependencias = { commerce, payments, catalogo: () => commerce.loadCatalog(), envios: [{ id: "recojo", label: "Recojo", priceUsd: 0 }], minutosQr: 30, maxPedidosPendientes };
  const pedido = (id: number, extra = {}) => void falso.bd["sale.order"].push({ id, name: `S${id}`, origin: "walisuma.bo", state: "draft", reference: false, create_date: "2027-01-04 13:30:00", ...extra });
  const escrituras = () => falso.llamadas.filter((l) => ["create", "write", "message_post"].includes(l.method)).length;
  return { ...falso, commerce, payments, d, estado, pedido, escrituras };
}

const comprar = (d: Dependencias) =>
  iniciarCheckout(d, {
    items: [{ productId: "100", variantId: "1001", quantity: 1 }], shippingId: "recojo", acceptTerms: true,
    customer: { name: "Ana Secreta", email: "ana@ejemplo.bo", phone: "+591 70000000" },
  });
const RECHAZO = { status: 503, message: MENSAJE_TOPE_PEDIDOS };

describe("conteo de pedidos sin pagar", () => {
  it.each(["json2", "jsonrpc"] as const)("en Odoo cuenta solo los del sitio, sin pagar y recientes (%s)", async (protocolo) => {
    vi.stubEnv("TZ", "America/La_Paz"); // en UTC no se notaría una fecha enviada en hora local
    const { commerce, pedido, llamadas } = preparar(undefined, protocolo);
    pedido(1);
    pedido(2, { state: "sent" });
    pedido(3, { create_date: "2027-01-04 13:00:00" }); // justo en el límite
    pedido(4, { create_date: "2027-01-04 12:59:59", write_date: "2027-01-04 13:59:00" });
    pedido(5, { state: "sale" });
    pedido(6, { state: "cancel" });
    pedido(7, { origin: false });
    expect(await commerce.contarPendientes(HACE_UNA_HORA, 40)).toBe(3);
    expect(await commerce.contarPendientes(HACE_UNA_HORA, 2)).toBe(2);
    expect(JSON.stringify(llamadas.at(-1)!.body)).toContain('"limit":2');
  });

  it("una respuesta que no es una lista es una falla, no cero", async () => {
    const commerce = new OdooCommerceProvider(construirConfig({}), new OdooClient({ url: "https://odoo.test", db: "p", apiKey: CLAVE, protocol: "json2", fetchImpl: async () => Response.json({}) }));
    await expect(commerce.contarPendientes(HACE_UNA_HORA, 40)).rejects.toBeInstanceOf(OdooError);
  });

  it("en modo semilla aplica la misma regla", async () => {
    const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
    const d: Dependencias = { commerce, payments: new MockQrProvider("s".repeat(40), Date.now), catalogo: () => commerce.loadCatalog(), envios: [{ id: "recojo", label: "Recojo", priceUsd: 0 }], minutosQr: 30, maxPedidosPendientes: 2 };
    const compra = () => iniciarCheckout(d, { items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }], shippingId: "recojo", acceptTerms: true, customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" } });
    const { orden } = await compra();
    await compra();
    await expect(compra()).rejects.toMatchObject(RECHAZO);
    await commerce.markPaid(orden.ref, { provider: "mock", transactionId: "tx", paidAt: AHORA.toISOString() });
    await compra();
    vi.setSystemTime(AHORA.getTime() + 61 * 60_000);
    expect(await commerce.contarPendientes(new Date(), 40)).toBe(0);
  });
});

describe("tope en la compra", () => {
  it("admite hasta el tope; al alcanzarlo no escribe en Odoo ni emite un QR", async () => {
    const { d, pedido, escrituras, payments } = preparar(3);
    pedido(1);
    pedido(2);
    await comprar(d);
    const antes = escrituras();
    const qr = vi.spyOn(payments, "createQr");
    await expect(comprar(d)).rejects.toMatchObject(RECHAZO);
    expect(escrituras()).toBe(antes);
    expect(qr).not.toHaveBeenCalled();
  });

  it("sin indicar un valor, el tope es 40", async () => {
    const { d, pedido } = preparar();
    for (let i = 1; i <= 39; i++) pedido(i);
    await comprar(d);
    await expect(comprar(d)).rejects.toMatchObject(RECHAZO);
  });

  it("se reabre al pagarse un pedido y al pasar la hora, aunque se haya renovado un QR", async () => {
    const { d, pedido, bd } = preparar(1);
    pedido(1);
    await expect(comprar(d)).rejects.toMatchObject(RECHAZO);
    bd["sale.order"][0].state = "sale";
    await comprar(d);
    await expect(comprar(d)).rejects.toMatchObject(RECHAZO);
    vi.setSystemTime(AHORA.getTime() + 61 * 60_000);
    bd["sale.order"][1].write_date = "2027-01-04 15:00:30";
    await comprar(d);
  });

  it("con el tope lleno, un pedido existente renueva su QR y se consulta", async () => {
    const { d } = preparar(1);
    const { orden } = await comprar(d);
    await expect(comprar(d)).rejects.toMatchObject(RECHAZO);
    expect((await emitirQr(d, (await d.commerce.getOrder(orden.ref))!)).amountBob).toBeGreaterThan(0);
    await expect(consultarEstado(d, orden.ref)).resolves.toBeTruthy();
  });

  it("si no puede contar, rechaza sin escribir; al recuperarse vuelve a vender", async () => {
    const { d, estado, escrituras } = preparar(1);
    for (const falla of ["sale.order.search_read", "res.partner.create"]) {
      estado.falla = falla;
      await expect(comprar(d)).rejects.toBeInstanceOf(OdooError);
      expect(escrituras()).toBe(falla === "res.partner.create" ? 1 : 0); // solo el intento fallido
    }
    estado.falla = "";
    await comprar(d); // con tope 1: las dos reservas se liberaron
  });

  it("veinte compras a la vez con tope 5 crean 5", async () => {
    const { d, bd } = preparar(5);
    const r = await Promise.allSettled(Array.from({ length: 20 }, () => comprar(d)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(5);
    expect(bd["sale.order"]).toHaveLength(5);
    expect(r.every((x) => x.status === "fulfilled" || (x.reason as Error).message === MENSAJE_TOPE_PEDIDOS)).toBe(true);
  });
});

describe("aviso y respuesta", () => {
  it("avisa una vez cada 10 minutos, sin datos del cliente", async () => {
    const { d, pedido } = preparar(1);
    pedido(1);
    for (let i = 0; i < 5; i++) await comprar(d).catch(() => {});
    expect(avisos()).toHaveLength(1);
    expect(avisos()[0]).toMatchObject({ severity: "ERROR", motivo: "pendientes_por_hora" });
    expect(lineas.join()).not.toMatch(/ana|70000000/i);
    vi.setSystemTime(AHORA.getTime() + 11 * 60_000);
    await comprar(d).catch(() => {});
    expect(avisos()).toHaveLength(2);
  });

  it("la API responde 503 con el mensaje, sin números y sin caché", async () => {
    const { d, pedido } = preparar(1);
    pedido(1);
    const r = await manejar(async () => Response.json(await comprar(d)))();
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("retry-after")).toBeNull();
    expect(await r.json()).toEqual({ error: MENSAJE_TOPE_PEDIDOS });
    expect(MENSAJE_TOPE_PEDIDOS).not.toMatch(/\d/);
  });

  it("la compra real usa el valor de la variable", async () => {
    vi.stubEnv("MAX_PEDIDOS_PENDIENTES_POR_HORA", "77");
    expect(dependencias().maxPedidosPendientes).toBe(77);
  });

  it("la configuración admite de 1 a 500 y no se puede apagar", () => {
    expect(construirConfig({}).MAX_PEDIDOS_PENDIENTES_POR_HORA).toBe(40);
    expect(construirConfig({ MAX_PEDIDOS_PENDIENTES_POR_HORA: "60" }).MAX_PEDIDOS_PENDIENTES_POR_HORA).toBe(60);
    for (const v of ["0", "501", "1.5", "x", "false"]) expect(() => construirConfig({ MAX_PEDIDOS_PENDIENTES_POR_HORA: v }), v).toThrow(/MAX_PEDIDOS_PENDIENTES_POR_HORA/);
  });
});
