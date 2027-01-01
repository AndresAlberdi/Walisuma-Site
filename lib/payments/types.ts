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
  /** Como `getStatus`, sin reutilizar un estado reciente. Solo si el proveedor los reutiliza. */
  consultarAhora?(transactionId: string): Promise<EventoPago>;
  /** Anula un cobro pendiente (al reemplazarlo por otro), si el proveedor lo permite. */
  cancel?(transactionId: string): Promise<void>;
}

export interface SolicitudTarjeta {
  orderRef: string;
  /** Monto en bolivianos calculado por el servidor, con 2 decimales. */
  amountBob: number;
  /** Único dato personal que se entrega a la pasarela. */
  email: string;
  expiresInMinutes: number;
  /** Origen público del sitio (https). De aquí salen la URL de aviso y la de retorno. */
  siteUrl: string;
  /** Transacción vigente de la orden si es de este proveedor. Se reutiliza si no venció. */
  intentoVigente?: string;
}

export interface CobroTarjeta {
  /** Identificador del intento: es lo que se guarda en la orden y se consulta. */
  transactionId: string;
  redirectUrl: string;
  expiresAt: string;
}

/** Un pago de un cobro, según la lista de la pasarela. */
export interface Abono {
  /** Lo distingue de otros pagos del mismo cobro. No cambia entre una lectura y otra. */
  huella: string;
  /** Ausente si la lista dice que fue en otra moneda. */
  amountBob?: number;
  paidAt?: string;
}

/** Un cobro con pagos según la lista de la pasarela, que incluye los que el sitio no llegó a conocer. */
export interface PagoRecibido {
  /** Identificador del intento. Si el pago no es de este sitio, el número que le dio la pasarela. */
  transactionId?: string;
  /** Ausente si el identificador no es de este sitio. */
  orderRef?: string;
  requestedBob?: number;
  /** Al menos uno, del más antiguo al más nuevo. */
  abonos: Abono[];
}

/** Proveedor de cobro con tarjeta en su propia página: el sitio nunca recibe los datos de la tarjeta. */
export interface CardPaymentProvider extends ProveedorPago {
  readonly medio: "card";
  /** Lanza `CobroYaPagado` si el cobro que iba a ofrecer ya tiene dinero. */
  crearCobro(s: SolicitudTarjeta): Promise<CobroTarjeta>;
  /** ¿La dirección del aviso la firmó este sitio? No prueba ningún pago y no llama a nadie. */
  avisoAutentico(transactionId: string, firma: string): boolean;
  /** Referencia de la orden contenida en la transacción, para los registros. */
  refDe(transactionId: string): string | undefined;
  consultarAhora(transactionId: string): Promise<EventoPago>;
  /** Pagos recibidos entre dos fechas, uno por cobro. Lanza si no pudo leerlos todos. */
  pagosRecibidos(desde: Date, hasta: Date, plazo?: AbortSignal): Promise<PagoRecibido[]>;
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
   * El QR ya emitido, si todavía se puede pagar y cobra exactamente `amountBob`; si no, `null`. No emite
   * ni anula nada. Sin este método, cada pedido de QR emite uno nuevo.
   */
  recuperarQr?(transactionId: string, amountBob: number): Promise<QrEmitido | null>;
  /**
   * Verifica la autenticidad de una notificación (webhook) y la interpreta.
   * Debe lanzar un error si la firma no es válida, y `AvisoNoReconocido` si lo es pero no la entiende.
   */
  parseWebhook(rawBody: string, headers: Headers): Promise<EventoPago>;
}
