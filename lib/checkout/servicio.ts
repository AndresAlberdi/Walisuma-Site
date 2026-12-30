import { z } from "zod";
import { guardarYAvisar, registrarAlerta } from "../alertas";
import { cotizar } from "../commerce/catalog";
import type { Catalog, CommerceProvider, ExchangeRate, MotivoRevision, Order } from "../commerce/types";
import { MENSAJE_TASA_VENCIDA, usdABob } from "../currency";
import { qrComoDataUrl } from "../qr";
import type { EventoPago, ProveedorPago, QrPaymentProvider } from "../payments/types";

/**
 * Flujo de compra con pago QR:
 *   1. Cotizar el carrito con precios del catálogo (servidor).
 *   2. Crear la orden en el origen (Odoo: sale.order en borrador).
 *   3. Convertir el total USD a BOB con el tipo de cambio vigente.
 *   4. Emitir el QR por el monto en BOB y registrar la transacción en la orden.
 *   5. Confirmar la orden cuando el proveedor informe el pago (consulta o webhook).
 *
 * Un pago real que no puede confirmar la orden (anulada, otro cobro vigente, otro monto) nunca se
 * descarta: queda registrado en la orden para que lo revise una persona.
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
  /** Proveedor que emitió un cobro, por su id. Sin indicar, solo se conoce el del QR. */
  proveedorPago?: (id: string) => ProveedorPago | null;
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

function registrar(severity: "WARNING" | "ERROR", message: string, datos: Record<string, unknown>) {
  console.warn(JSON.stringify({ severity, message, ...datos }));
}

function proveedorDe(d: Dependencias, id: string): ProveedorPago | null {
  return d.payments.id === id ? d.payments : (d.proveedorPago?.(id) ?? null);
}

const centavos = (monto: number) => Math.round(monto * 100);

const hayDinero = (p: EventoPago) => p.status === "paid" || Boolean(p.inReview);

/** Sin alguno de los dos montos no hay forma de comprobar el pago: no coincide. */
function montoCoincide(p: EventoPago): boolean {
  return !p.inReview && p.amountBob != null && p.requestedBob != null && centavos(p.amountBob) === centavos(p.requestedBob);
}

/** Registra en la orden un pago que no la confirma. Lanza si no pudo: quien llama debe reintentar. */
async function registrarSinAplicar(d: Dependencias, ref: string, proveedor: ProveedorPago, pago: EventoPago, reason: MotivoRevision) {
  await guardarYAvisar({ ref, proveedor: proveedor.id, tx: pago.transactionId, motivo: reason }, () =>
    d.commerce.recordUnmatchedPayment(ref, {
      provider: proveedor.id,
      medio: proveedor.medio,
      transactionId: pago.transactionId,
      amountBob: pago.amountBob,
      requestedBob: pago.requestedBob,
      paidAt: pago.paidAt,
      reason,
    }),
  );
}

function exigirVigente(tasa: ExchangeRate): ExchangeRate {
  if (tasa.stale) throw new ErrorNegocio(MENSAJE_TASA_VENCIDA, 503);
  return tasa;
}

const tasaParaCobrar = async (d: Dependencias) => exigirVigente(await d.commerce.getExchangeRate());

export async function emitirQr(d: Dependencias, orden: Order, tasaVigente?: ExchangeRate): Promise<QrParaCliente> {
  if (orden.status !== "pending_payment") throw new ErrorNegocio("La orden ya no admite pagos", 409);
  const anterior = separarReferenciaPago(orden.paymentReference);
  if (anterior) {
    const emisor = proveedorDe(d, anterior.proveedor);
    if (!emisor) {
      // No se puede saber si ese cobro ya se pagó: emitir otro arriesga cobrar dos veces.
      registrarAlerta("cobro_por_verificar", { ref: orden.ref, ...anterior, motivo: "proveedor_no_configurado" });
      throw new ErrorNegocio("Este pedido tiene un pago en revisión. Contáctenos para completarlo.", 409);
    }
    const estado = await emisor.getStatus(anterior.tx);
    if (hayDinero(estado) && !montoCoincide(estado)) {
      await registrarSinAplicar(d, orden.ref, emisor, estado, "monto_distinto");
      throw new ErrorNegocio("Recibimos un pago que está en revisión. No vuelva a pagar: le contactaremos.", 409);
    }
    if (estado.status === "paid") throw new ErrorNegocio("La orden ya fue pagada", 409);
    await emisor.cancel?.(anterior.tx);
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
  /** Hay un pago que no confirmó la orden: el cliente no debe volver a pagar. */
  enRevision?: boolean;
}

/** Consulta el cobro vigente de una orden pendiente y aplica el resultado. */
async function revisarCobroVigente(d: Dependencias, orden: Order, proveedor: ProveedorPago, tx: string): Promise<EstadoOrden> {
  const pago = await proveedor.getStatus(tx);
  if (!hayDinero(pago)) return { orden, pago };
  const sinAplicar = async (motivo: MotivoRevision, actual = orden): Promise<EstadoOrden> => {
    await registrarSinAplicar(d, orden.ref, proveedor, pago, motivo);
    return { orden: actual, pago, enRevision: true };
  };
  if (!montoCoincide(pago)) return sinAplicar("monto_distinto");
  const confirmada = await d.commerce.markPaid(orden.ref, {
    provider: proveedor.id,
    medio: proveedor.medio,
    transactionId: tx,
    amountBob: pago.amountBob,
    paidAt: pago.paidAt ?? new Date().toISOString(),
  });
  // Se anuló entre la lectura y la confirmación.
  if (confirmada.status === "cancelled") return sinAplicar("orden_anulada", confirmada);
  return { orden: confirmada, pago };
}

/** Consulta el estado y, si el proveedor informa el pago, confirma la orden (idempotente). */
export async function consultarEstado(d: Dependencias, ref: string): Promise<EstadoOrden> {
  const orden = await d.commerce.getOrder(ref);
  if (!orden) throw new ErrorNegocio("Orden no encontrada", 404);
  const r = separarReferenciaPago(orden.paymentReference);
  const proveedor = r && proveedorDe(d, r.proveedor);
  if (!r || !proveedor || orden.status === "paid") return { orden, pago: null };
  if (orden.status === "cancelled") {
    // Un pago tardío no debe perderse, pero la falla del proveedor no impide mostrar la orden anulada.
    const pago = await proveedor.getStatus(r.tx).catch((e: Error) => {
      registrar("WARNING", "No se pudo consultar el cobro de una orden anulada", { ref, proveedor: proveedor.id, error: e.message });
      return null;
    });
    if (pago && hayDinero(pago)) await registrarSinAplicar(d, ref, proveedor, pago, "orden_anulada");
    return { orden, pago: null };
  }
  return revisarCobroVigente(d, orden, proveedor, r.tx);
}

/**
 * Procesa una notificación de pago ya verificada por el proveedor del QR. Nunca confía en ella: vuelve
 * a consultar el cobro. Devuelve `null` si no cambió ni confirmó la orden.
 */
export async function procesarEvento(d: Dependencias, ev: EventoPago): Promise<EstadoOrden | null> {
  if (!hayDinero(ev)) return null;
  const orden = ev.orderRef ? await d.commerce.getOrder(ev.orderRef) : null;
  const r = separarReferenciaPago(orden?.paymentReference ?? null);
  const vigente = r?.proveedor === d.payments.id && r.tx === ev.transactionId;
  if (orden?.status === "pending_payment" && vigente) {
    const estado = await revisarCobroVigente(d, orden, d.payments, ev.transactionId);
    return estado.enRevision ? null : estado;
  }
  const pago = await d.payments.getStatus(ev.transactionId);
  if (hayDinero(pago)) {
    if (!orden) {
      // Sin orden donde anotarlo, esta señal es su único rastro en el sitio.
      registrarAlerta("pago_revisar", { ref: ev.orderRef, proveedor: d.payments.id, tx: ev.transactionId, motivo: "orden_inexistente" });
      return null;
    }
    const motivo = orden.status === "cancelled" ? "orden_anulada" : vigente ? "orden_ya_confirmada" : "no_vigente";
    // Si es el pago que confirmó la orden, ya está registrado y no se repite.
    await registrarSinAplicar(d, orden.ref, d.payments, pago, motivo);
  }
  return orden?.status === "paid" && vigente ? { orden, pago: null } : null;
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
    payment: e.pago ? { status: e.enRevision ? ("review" as const) : e.pago.status, paidAt: e.pago.paidAt ?? null } : null,
  };
}
