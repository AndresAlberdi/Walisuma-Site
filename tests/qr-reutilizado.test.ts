import { beforeEach, describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { consultarEstado, emitirQr, iniciarCheckout, type Dependencias } from "@/lib/checkout/servicio";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import { MAX_VENTANAS, permitir } from "@/lib/security/rate-limit";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

const MINUTO = 60_000;

async function pedidoConQr() {
  const t = { sinImagen: false };
  const falso = new ManejoQrFalso();
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const payments = new ManejoQrProvider({
    baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, maxEmisionesPorHora: 10_000, fetch: async (u, i) => (t.sinImagen && String(u).endsWith("/qr") ? Response.json({ error: { codigo: "SIN_IMAGEN" } }, { status: 404 }) : falso.fetch(u, i)),
  });
  const d: Dependencias = {
    commerce, payments, catalogo: () => commerce.loadCatalog(),
    envios: [{ id: "la-paz", label: "Envío La Paz", priceUsd: 5 }], minutosQr: 30,
  };
  const { orden: { ref }, qr } = await iniciarCheckout(d, {
    items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
    shippingId: "la-paz",
    customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
    acceptTerms: true,
  });
  falso.pedidos.length = 0;
  const pedir = async () => emitirQr(d, (await commerce.getOrder(ref))!);
  const escrituras = () => falso.pedidos.filter((p) => p.metodo === "POST").map((p) => p.ruta.split("/").pop());
  return Object.assign(t, { d, falso, commerce, ref, qr, cobro: falso.cobros.get(qr.transactionId)!, pedir, escrituras });
}

describe("volver a pedir el QR de un pedido", () => {
  it("entrega el mismo mientras siga vigente: no emite, no anula y no gasta el cupo", async () => {
    const t = await pedidoConQr();
    const anotar = vi.spyOn(t.commerce, "attachPayment");
    for (let i = 0; i < 20; i++) expect(await t.pedir()).toEqual(t.qr);
    expect(t.escrituras()).toEqual([]);
    expect(anotar).not.toHaveBeenCalled();
    expect(t.falso.cobros.size).toBe(1);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof pedidoConQr>>) => unknown]>([
    ["venció", (t) => (t.cobro.estado = "VENCIDO")],
    ["está por vencer", (t) => (t.cobro.venceEn = new Date(Date.now() + 4 * MINUTO).toISOString())],
    ["trae una fecha ilegible", (t) => (t.cobro.venceEn = "pronto")],
    ["cobra otro monto porque cambió la tasa", (t) => vi.spyOn(t.commerce, "getExchangeRate").mockResolvedValue({ usdToBob: 7, source: "prueba", effectiveDate: null, stale: false } as never)],
    ["no tiene imagen que mostrar", (t) => {
      t.sinImagen = true;
    }],
  ])("si el QR %s, anula ese y emite otro", async (_, cambiar) => {
    const t = await pedidoConQr();
    cambiar(t);
    expect((await t.pedir()).transactionId).not.toBe(t.qr.transactionId);
    expect(t.escrituras()).toEqual(["anular", "cobros"]);
    expect(t.cobro.estado).toBe("ANULADO");
  });

  it("si ya se pagó, no entrega ningún QR y el pedido se confirma", async () => {
    const t = await pedidoConQr();
    t.falso.pagar(t.qr.transactionId);
    await expect(t.pedir()).rejects.toMatchObject({ status: 409 });
    expect(t.escrituras()).toEqual([]);
    expect((await consultarEstado(t.d, t.ref)).orden.status).toBe("paid");
  });

  it("con la tasa vencida no entrega el QR, pero antes verifica si ya se pagó", async () => {
    const t = await pedidoConQr();
    vi.spyOn(t.commerce, "getExchangeRate").mockResolvedValue({ usdToBob: 6.96, source: "prueba", effectiveDate: null, stale: true } as never);
    t.falso.pagar(t.qr.transactionId);
    await expect(t.pedir()).rejects.toMatchObject({ status: 409 });
  });
});

it("llenar la memoria de cupos no reinicia el tope de emisiones por hora", async () => {
  const falso = new ManejoQrFalso();
  const p = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, maxEmisionesPorHora: 1, fetch: falso.fetch });
  const emitir = () => p.createQr({ orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 });
  await emitir().catch(() => {}); // abre la ventana, o ya la abrió otra prueba
  for (const uso of ["cupos", "tokens"] as const) for (let i = 0; i <= MAX_VENTANAS; i++) permitir(`x${i}`, 1, 7_200_000, Date.now(), uso);
  await expect(emitir()).rejects.toMatchObject({ codigo: "TOPE_LOCAL" });
});
