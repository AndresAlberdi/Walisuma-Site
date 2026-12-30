/**
 * Contrato de un proveedor de cobro por QR (QR interoperable boliviano o agregador).
 * Para incorporar un banco o pasarela real se implementa esta interfaz en
 * lib/payments/<proveedor>.ts y se registra en lib/payments/index.ts.
 */

export type MedioPago = "qr" | "card";

export type EstadoPago = "pending" | "paid" | "expired" | "failed";

export interface SolicitudQr {
  /** Referencia de la orden (glosa del cobro). */
  orderRef: string;
  /** Monto a cobrar en bolivianos, con 2 decimales. */
  amountBob: number;
  description: string;
  expiresInMinutes: number;
  /**
   * Clave estable de esta emisión (la transacción anterior de la orden, o «inicial»):
   * dos emisiones simultáneas sobre el mismo estado de la orden comparten clave, y un
   * proveedor idempotente las resuelve en un solo QR. Opcional para el proveedor.
   */
  idempotencyKey?: string;
}

export interface QrEmitido {
  transactionId: string;
  /** Contenido a codificar en el QR (cadena EMV o el que entregue el proveedor). */
  qrPayload: string;
  /** Imagen ya generada por el proveedor (data URL), si la entrega. */
  qrImage?: string;
  expiresAt: string;
}

export interface EventoPago {
  transactionId: string;
  /** Referencia de la orden informada por el proveedor (glosa), para conciliar. */
  orderRef?: string;
  status: EstadoPago;
  paidAt?: string;
  /** Monto efectivamente cobrado, para conciliación. */
  amountBob?: number;
  /** Monto solicitado al emitir el cobro. Un pago solo confirma la orden si ambos montos coinciden. */
  requestedBob?: number;
  /**
   * Hay dinero cobrado que el proveedor no da por bueno (p. ej. por otro monto) y que debe revisar una
   * persona. Va con `status` distinto de `paid`: nunca confirma la orden, pero tampoco se ignora.
   */
  inReview?: boolean;
}

/** Lo que la compra necesita de cualquier proveedor para seguir un cobro ya emitido. */
export interface ProveedorPago {
  readonly id: string;
  /** Sin indicar, `qr`. */
  readonly medio?: MedioPago;
  getStatus(transactionId: string): Promise<EventoPago>;
  /** Anula un cobro pendiente (al reemplazarlo por otro), si el proveedor lo permite. */
  cancel?(transactionId: string): Promise<void>;
}

/** Aviso con firma válida cuyo contenido no se entiende: quizá el proveedor cambió su formato. */
export class AvisoNoReconocido extends Error {
  constructor() {
    super("Notificación no reconocida");
    this.name = "AvisoNoReconocido";
  }
}

export interface QrPaymentProvider extends ProveedorPago {
  createQr(s: SolicitudQr): Promise<QrEmitido>;
  /**
   * Verifica la autenticidad de una notificación (webhook) y la interpreta.
   * Debe lanzar un error si la firma no es válida, y `AvisoNoReconocido` si lo es pero no la entiende.
   */
  parseWebhook(rawBody: string, headers: Headers): Promise<EventoPago>;
}
