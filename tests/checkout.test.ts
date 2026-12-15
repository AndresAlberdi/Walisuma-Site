import { describe, expect, it } from "vitest";
import { SeedCommerceProvider, generarReferencia, imagenCategoriaLocal } from "@/lib/commerce/seed-provider";
import {
  consultarEstado,
  emitirQr,
  esquemaCheckout,
  iniciarCheckout,
  montoEnBob,
  procesarEvento,
  resumenPublico,
  separarReferenciaPago,
  type Dependencias,
} from "@/lib/checkout/servicio";
import { CABECERA_FIRMA, MockQrProvider, firmar, firmaValida } from "@/lib/payments/mock";

const envios = [
  { id: "recojo", label: "Recojo en tienda", priceUsd: 0 },
  { id: "la-paz", label: "Envío La Paz", priceUsd: 5 },
];

function deps(reloj: () => number = Date.now): Dependencias & { payments: MockQrProvider } {
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  return {
    commerce,
    payments: new MockQrProvider("s".repeat(40), reloj),
    catalogo: () => commerce.loadCatalog(),
    envios,
    minutosQr: 30,
  };
}

const cliente = { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" };
const entrada = {
  items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
  shippingId: "la-paz",
  customer: cliente,
  acceptTerms: true as const,
};

describe("validación de entrada", () => {
  it("acepta una solicitud válida y rechaza teléfonos o términos inválidos", () => {
    expect(esquemaCheckout.safeParse(entrada).success).toBe(true);
    expect(esquemaCheckout.safeParse({ ...entrada, customer: { ...cliente, phone: "abc" } }).success).toBe(false);
    expect(esquemaCheckout.safeParse({ ...entrada, acceptTerms: false }).success).toBe(false);
    expect(esquemaCheckout.safeParse({ ...entrada, items: [] }).success).toBe(false);
  });
});

describe("flujo de compra con QR simulado", () => {
  it("crea la orden, cobra en BOB y confirma tras el pago", async () => {
    const d = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    expect(orden.total).toBe(170);
    expect(qr.amountBob).toBe(1183.2);
    expect(qr.image).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(qr.simulated).toBe(true);

    let estado = await consultarEstado(d, orden.ref);
    expect(estado.orden.status).toBe("pending_payment");
    expect(estado.pago?.status).toBe("pending");

    await d.payments.simularPago(qr.transactionId);
    estado = await consultarEstado(d, orden.ref);
    expect(estado.orden.status).toBe("paid");
    expect(resumenPublico(estado)).toMatchObject({ ref: orden.ref, status: "paid", customerName: "Ana Pérez" });
    expect(JSON.stringify(resumenPublico(estado))).not.toContain("ana@ejemplo.bo");

    await expect(emitirQr(d, estado.orden)).rejects.toThrow(/ya no admite/);
    expect((await consultarEstado(d, orden.ref)).pago).toBeNull();
  });

  it("rechaza envío inválido, carrito con problemas y orden inexistente", async () => {
    const d = deps();
    await expect(iniciarCheckout(d, { ...entrada, shippingId: "dron" })).rejects.toThrow(/envío/);
    await expect(iniciarCheckout(d, { ...entrada, items: [{ productId: "0", variantId: null, quantity: 1 }] })).rejects.toMatchObject({ status: 409 });
    await expect(consultarEstado(d, "WS-NO-EXISTE")).rejects.toMatchObject({ status: 404 });
  });

  it("al regenerar el QR anula el anterior y solo confirma la transacción vigente", async () => {
    const d = deps();
    const { orden, qr } = await iniciarCheckout(d, { ...entrada, shippingId: "recojo" });
    const nuevo = await emitirQr(d, (await d.commerce.getOrder(orden.ref))!);
    expect(nuevo.transactionId).not.toBe(qr.transactionId);
    expect((await d.payments.getStatus(qr.transactionId)).status).toBe("failed");

    const viejo = await d.payments.getStatus(qr.transactionId);
    expect(await procesarEvento(d, { ...viejo, status: "paid" })).toBeNull();
    expect(await procesarEvento(d, { transactionId: nuevo.transactionId, status: "pending", orderRef: orden.ref })).toBeNull();

    const cuerpo = JSON.stringify({ transactionId: nuevo.transactionId, status: "paid" });
    const ev = await d.payments.parseWebhook(cuerpo, new Headers({ [CABECERA_FIRMA]: firmar(cuerpo, "s".repeat(40)) }));
    const r = await procesarEvento(d, ev);
    expect(r?.orden.status).toBe("paid");
  });

  it("marca como vencido un QR expirado y no permite pagarlo", async () => {
    let ahora = Date.now();
    const d = deps(() => ahora);
    const { orden, qr } = await iniciarCheckout(d, entrada);
    ahora += 31 * 60_000;
    expect((await consultarEstado(d, orden.ref)).pago?.status).toBe("expired");
    expect((await d.payments.simularPago(qr.transactionId)).status).toBe("expired");
  });
});

describe("webhook simulado", () => {
  const p = new MockQrProvider("s".repeat(40));
  it("rechaza firmas inválidas o ausentes y secreto no configurado", async () => {
    expect(firmaValida("a", null, "s")).toBe(false);
    expect(firmaValida("a", firmar("a", "s"), "s")).toBe(true);
    await expect(p.parseWebhook("{}", new Headers({ [CABECERA_FIRMA]: "sha256=00" }))).rejects.toThrow(/Firma/);
    const cuerpo = JSON.stringify({ transactionId: 1, status: "paid" });
    await expect(p.parseWebhook(cuerpo, new Headers({ [CABECERA_FIRMA]: firmar(cuerpo, "s".repeat(40)) }))).rejects.toThrow(/no reconocida/);
    await expect(new MockQrProvider(undefined).parseWebhook("{}", new Headers())).rejects.toThrow(/no configurado/);
    expect((await p.getStatus("NO-EXISTE")).status).toBe("failed");
    await expect(p.simularPago("NO-EXISTE")).rejects.toThrow();
  });
});

describe("utilidades", () => {
  it("calcula el monto en BOB según la moneda de la orden", () => {
    expect(montoEnBob({ total: 10, currency: "USD" }, 6.96)).toBe(69.6);
    expect(montoEnBob({ total: 69.604, currency: "BOB" }, 6.96)).toBe(69.6);
    expect(() => montoEnBob({ total: 1, currency: "EUR" }, 6.96)).toThrow(/no soportada/);
  });

  it("separa la referencia de pago y genera referencias de orden", () => {
    expect(separarReferenciaPago("mock:TX:1")).toEqual({ proveedor: "mock", tx: "TX:1" });
    expect(separarReferenciaPago("sin-proveedor")).toBeNull();
    expect(generarReferencia(new Date("2026-12-15T00:00:00Z"))).toMatch(/^WS-20261215-[0-9A-F]{8}$/);
    expect(imagenCategoriaLocal("mujer")).toBe("/media/sitio/categoria-mujer.jpg");
    expect(imagenCategoriaLocal("no-existe")).toBeNull();
  });

  it("registra leads y tasa fija en modo semilla", async () => {
    const d = deps();
    await expect(d.commerce.createLead({ name: "x", email: "x@y.bo", subject: "s", message: "m" })).resolves.toBeUndefined();
    expect((await d.commerce.getExchangeRate()).usdToBob).toBe(6.96);
    await expect(d.commerce.attachPayment("NO", { provider: "mock", transactionId: "t", amountBob: 1, rate: 1 })).rejects.toThrow();
    await expect(d.commerce.markPaid("NO", { provider: "mock", transactionId: "t", paidAt: "" })).rejects.toThrow();
  });
});
