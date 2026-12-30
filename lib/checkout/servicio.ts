import { z } from "zod";
import { cotizar } from "../commerce/catalog";
import type { Catalog, CommerceProvider, ExchangeRate, Order } from "../commerce/types";
import { MENSAJE_TASA_VENCIDA, usdABob } from "../currency";
import { qrComoDataUrl } from "../qr";
import type { EventoPago, QrPaymentProvider } from "../payments/types";

/**
 * Flujo de compra con pago QR:
 *   1. Cotizar el carrito con precios del catálogo (servidor).
 *   2. Crear la orden en el origen (Odoo: sale.order en borrador).
 *   3. Convertir el total USD a BOB con el tipo de cambio vigente.
 *   4. Emitir el QR por el monto en BOB y registrar la transacción en la orden.
 *   5. Confirmar la orden cuando el proveedor informe el pago (consulta o webhook).
 */

export class ErrorNegocio extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly detalles?: unknown,
  ) {
    super(message);
    this.name = "ErrorNegocio";
  }
}

export interface Dependencias {
  commerce: CommerceProvider;
  payments: QrPaymentProvider;
  catalogo: () => Promise<Catalog>;
  envios: { id: string; label: string; priceUsd: number }[];
  minutosQr: number;
}

const texto = (max: number) => z.string().trim().max(max);

export const esquemaItems = z
  .array(
    z.object({
      productId: z.string().min(1).max(40),
      variantId: z.string().min(1).max(40).nullable(),
      options: z.record(z.string().max(40), z.string().max(80)).optional(),
      quantity: z.number().int().min(1).max(10),
    }),
  )
  .min(1)
  .max(30);

export const esquemaCheckout = z.object({
  items: esquemaItems,
  shippingId: z.string().min(1).max(40),
  customer: z.object({
    name: texto(120).min(3),
    email: z.email().max(160),
    phone: texto(30).regex(/^[+0-9 ()-]{6,30}$/, "Teléfono inválido"),
    documentId: texto(30).optional(),
    address: texto(240).optional(),
    city: texto(80).optional(),
    notes: texto(500).optional(),
  }),
  acceptTerms: z.literal(true),
});

export type EntradaCheckout = z.infer<typeof esquemaCheckout>;

export interface QrParaCliente {
  transactionId: string;
  image: string;
  amountBob: number;
  rate: number;
  rateSource: string;
  /** Fecha de vigencia de la tasa (AAAA-MM-DD), si se conoce. */
  rateDate: string | null;
  expiresAt: string;
  simulated: boolean;
}

/** Monto a cobrar en BOB según la moneda en que el origen expresa la orden. */
export function montoEnBob(orden: Pick<Order, "total" | "currency">, usdToBob: number): number {
  if (orden.currency === "BOB") return Math.round(orden.total * 100) / 100;
  if (orden.currency === "USD") return usdABob(orden.total, usdToBob);
  throw new ErrorNegocio(`Moneda de orden no soportada para QR: ${orden.currency}`, 500);
}

export function separarReferenciaPago(ref: string | null): { proveedor: string; tx: string } | null {
  if (!ref) return null;
  const i = ref.indexOf(":");
  return i > 0 ? { proveedor: ref.slice(0, i), tx: ref.slice(i + 1) } : null;
}

function exigirVigente(tasa: ExchangeRate): ExchangeRate {
  if (tasa.stale) throw new ErrorNegocio(MENSAJE_TASA_VENCIDA, 503);
  return tasa;
}

const tasaParaCobrar = async (d: Dependencias) => exigirVigente(await d.commerce.getExchangeRate());

export async function emitirQr(d: Dependencias, orden: Order, tasaVigente?: ExchangeRate): Promise<QrParaCliente> {
  if (orden.status !== "pending_payment") throw new ErrorNegocio("La orden ya no admite pagos", 409);
  const anterior = separarReferenciaPago(orden.paymentReference);
  if (anterior && anterior.proveedor === d.payments.id) {
    const estado = await d.payments.getStatus(anterior.tx);
    if (estado.status === "paid") throw new ErrorNegocio("La orden ya fue pagada", 409);
    await d.payments.cancel?.(anterior.tx);
  }
  const tasa = tasaVigente ? exigirVigente(tasaVigente) : await tasaParaCobrar(d);
  const amountBob = montoEnBob(orden, tasa.usdToBob);
  if (amountBob <= 0) throw new ErrorNegocio("El total de la orden no es cobrable", 422);
  const qr = await d.payments.createQr({
    orderRef: orden.ref,
    amountBob,
    description: `Walisuma ${orden.ref}`,
    expiresInMinutes: d.minutosQr,
    idempotencyKey: orden.paymentReference ?? "inicial",
  });
  await d.commerce.attachPayment(orden.ref, {
    provider: d.payments.id,
    transactionId: qr.transactionId,
    amountBob,
    rate: tasa.usdToBob,
    rateDate: tasa.effectiveDate,
  });
  return {
    transactionId: qr.transactionId,
    image: qr.qrImage ?? (await qrComoDataUrl(qr.qrPayload)),
    amountBob,
    rate: tasa.usdToBob,
    rateSource: tasa.source,
    rateDate: tasa.effectiveDate,
    expiresAt: qr.expiresAt,
    simulated: d.payments.id === "mock",
  };
}

export async function iniciarCheckout(d: Dependencias, entrada: EntradaCheckout) {
  const envio = d.envios.find((e) => e.id === entrada.shippingId);
  if (!envio) throw new ErrorNegocio("Método de envío inválido");
  const quote = cotizar(await d.catalogo(), entrada.items, envio);
  if (quote.issues.length) throw new ErrorNegocio("Hay productos del carrito que requieren atención", 409, quote.issues);
  if (!quote.lines.length) throw new ErrorNegocio("El carrito está vacío");
  // La tasa se valida antes de crear el pedido: con tasa vencida no queda un borrador huérfano en Odoo.
  const tasa = await tasaParaCobrar(d);
  const orden = await d.commerce.createOrder({ quote, customer: entrada.customer });
  if (Math.abs(orden.currency === "USD" ? orden.total - quote.total : 0) > 0.01) {
    // El total autoritativo es el del origen (Odoo aplica su lista de precios e impuestos).
    console.warn(JSON.stringify({ severity: "WARNING", message: "Diferencia entre cotización web y orden", ref: orden.ref, web: quote.total, origen: orden.total }));
  }
  const qr = await emitirQr(d, orden, tasa);
  return { orden, qr };
}

export interface EstadoOrden {
  orden: Order;
  pago: EventoPago | null;
}

/** Consulta el estado y, si el proveedor informa el pago, confirma la orden (idempotente). */
export async function consultarEstado(d: Dependencias, ref: string): Promise<EstadoOrden> {
  const orden = await d.commerce.getOrder(ref);
  if (!orden) throw new ErrorNegocio("Orden no encontrada", 404);
  if (orden.status !== "pending_payment") return { orden, pago: null };
  const r = separarReferenciaPago(orden.paymentReference);
  if (!r || r.proveedor !== d.payments.id) return { orden, pago: null };
  const pago = await d.payments.getStatus(r.tx);
  if (pago.status !== "paid") return { orden, pago };
  const confirmada = await d.commerce.markPaid(ref, {
    provider: d.payments.id,
    transactionId: r.tx,
    amountBob: pago.amountBob,
    paidAt: pago.paidAt ?? new Date().toISOString(),
  });
  return { orden: confirmada, pago };
}

/** Procesa una notificación de pago ya verificada por el proveedor. */
export async function procesarEvento(d: Dependencias, ev: EventoPago): Promise<EstadoOrden | null> {
  if (ev.status !== "paid" || !ev.orderRef) return null;
  const orden = await d.commerce.getOrder(ev.orderRef);
  const r = separarReferenciaPago(orden?.paymentReference ?? null);
  // Solo se confirma si la transacción notificada es la vigente de esa orden.
  if (!orden || !r || r.proveedor !== d.payments.id || r.tx !== ev.transactionId) return null;
  return consultarEstado(d, ev.orderRef);
}

/** Resumen público de una orden: sin datos personales más allá del nombre. */
export function resumenPublico(e: EstadoOrden) {
  return {
    ref: e.orden.ref,
    status: e.orden.status,
    createdAt: e.orden.createdAt,
    customerName: e.orden.customer.name,
    lines: e.orden.lines,
    total: e.orden.total,
    currency: e.orden.currency,
    payment: e.pago ? { status: e.pago.status, paidAt: e.pago.paidAt ?? null } : null,
  };
}
