/** Modelo de dominio del sitio, independiente del origen (semilla u Odoo). Montos en USD. */

import type { MedioPago } from "../payments/types";

export interface ProductImage {
  src: string;
  alt: string;
  width: number;
  height: number;
}

export interface AttributeValue {
  slug: string;
  name: string;
}

export interface ProductAttribute {
  name: string;
  /** true si el atributo distingue variantes (Color, Talla); false si es informativo. */
  variant: boolean;
  values: AttributeValue[];
}

export interface Variant {
  id: string;
  sku: string;
  price: number;
  /** Atributo -> slug del valor; null significa «cualquier valor» (comodín de WooCommerce). */
  attributes: Record<string, string | null>;
  inStock: boolean;
  purchasable: boolean;
  imageIndex?: number;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  sku: string;
  type: "simple" | "variable";
  /** HTML saneado (p, br, strong, em, ul, ol, li). */
  shortDescription: string;
  description: string;
  price: number;
  priceMax: number;
  currency: string;
  images: ProductImage[];
  categorySlugs: string[];
  attributes: ProductAttribute[];
  variants: Variant[];
  inStock: boolean;
}

export interface Category {
  id: string;
  slug: string;
  name: string;
  parentSlug: string | null;
  description: string;
  image: string | null;
}

export interface Catalog {
  generatedAt: string;
  source: string;
  currency: string;
  categories: Category[];
  products: Product[];
}

export interface CartItemInput {
  productId: string;
  variantId: string | null;
  /** Selección para variantes con atributos comodín (p. ej. Talla «cualquiera»). */
  options?: Record<string, string>;
  quantity: number;
}

export interface PricedLine {
  productId: string;
  variantId: string | null;
  /** Identificador del artículo vendible en el origen (variante o producto simple). */
  sellableId: string;
  name: string;
  optionsLabel: string;
  options: Record<string, string>;
  image: ProductImage | null;
  slug: string;
  unitPrice: number;
  quantity: number;
  subtotal: number;
}

export interface Quote {
  lines: PricedLine[];
  issues: { productId: string; variantId: string | null; message: string }[];
  subtotal: number;
  shipping: { id: string; label: string; price: number } | null;
  total: number;
}

export interface Customer {
  name: string;
  email: string;
  phone: string;
  documentId?: string;
  address?: string;
  city?: string;
  notes?: string;
}

export type OrderStatus = "pending_payment" | "paid" | "cancelled";

export interface Order {
  ref: string;
  status: OrderStatus;
  createdAt: string;
  customer: Pick<Customer, "name" | "email">;
  lines: { name: string; quantity: number; unitPrice: number; subtotal: number }[];
  /** Total en la moneda de la orden (USD). */
  total: number;
  currency: string;
  paymentReference: string | null;
}

export interface CreateOrderInput {
  quote: Quote;
  customer: Customer;
}

export interface ExchangeRate {
  /** Bolivianos por 1 USD. */
  usdToBob: number;
  source: "fixed" | "odoo";
  /** Momento de la consulta (ISO 8601). */
  at: string;
  /** Fecha (AAAA-MM-DD, Bolivia) desde la que rige la tasa; null si es fija o desconocida. */
  effectiveDate: string | null;
  /** Vencida: más antigua que EXCHANGE_RATE_MAX_AGE_DAYS. Con tasa vencida no se emite cobro en BOB. */
  stale: boolean;
}

export interface PaymentRecord {
  provider: string;
  /** Sin indicar, `qr`. */
  medio?: MedioPago;
  transactionId: string;
  amountBob: number;
  rate: number;
  /** Fecha de vigencia de la tasa aplicada (AAAA-MM-DD), si se conoce. */
  rateDate?: string | null;
}

export interface PagoConfirmado {
  provider: string;
  /** Sin indicar, `qr`. */
  medio?: MedioPago;
  transactionId: string;
  amountBob?: number;
  paidAt: string;
}

/** Por qué un pago real no confirmó la orden y debe revisarlo una persona. */
export type MotivoRevision = "orden_anulada" | "orden_ya_confirmada" | "no_vigente" | "monto_distinto";

export interface PagoSinAplicar extends Omit<PagoConfirmado, "paidAt"> {
  reason: MotivoRevision;
  requestedBob?: number;
  paidAt?: string;
}

/** Lo que el sitio dejó escrito en la orden sobre sus cobros. */
export interface CobrosAnotados {
  /** Cada cobro emitido, en orden. Sin `proveedor`, `tx` o `amountBob` si la nota no se pudo interpretar. */
  emitidos: { medio: MedioPago; proveedor?: string; tx?: string; amountBob?: number }[];
  /** Pagos por revisar, como «proveedor:transacción» o, si el cobro recibió varios, «proveedor:transacción:pago-…». */
  porRevisar: string[];
}

export interface LeadInput {
  name: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
}

/**
 * Qué se sabe del cobro de un pedido por sus notas. Solo `qr` y `sin_cobro` permiten anularlo.
 * - `tarjeta`: tuvo alguna vez un cobro con tarjeta, cuyo enlace puede seguir pagable aunque haya pasado a QR.
 * - `revisar`: tiene un pago anotado.
 * - `desconocido`: faltan las notas que lo probarían (no se guardaron, o el usuario del sitio no las ve).
 */
export type RastroCobro = "qr" | "sin_cobro" | "tarjeta" | "revisar" | "desconocido";

export interface PedidoSinPagar {
  id: number;
  ref: string;
  paymentReference: string | null;
  rastro: RastroCobro;
  /** Todos los QR que se le emitieron, incluido el vigente. */
  cobrosQr: { proveedor: string; tx: string }[];
}

/**
 * `cambio`: al releerlo ya no cumplía las condiciones. `rechazado`: el origen respondió y no lo anuló.
 * Si no se sabe qué pasó, `anular` lanza.
 */
export type ResultadoAnular = "anulado" | "cambio" | "rechazado";

/** Lo que necesita la limpieza diaria (`lib/tareas/limpieza.ts`). El modo semilla no la tiene. */
export interface LimpiezaPedidos {
  /** Identificadores de los pedidos web sin confirmar ni cambios desde `hasta`. */
  pedidosSinPagar(hasta: Date): Promise<number[]>;
  /** Repite las condiciones de `pedidosSinPagar`: no devuelve los que cambiaron desde entonces. */
  leer(ids: number[], hasta: Date): Promise<PedidoSinPagar[]>;
  /**
   * Anula el pedido si, al releerlo, sigue sin confirmar, con la misma referencia de pago y con un rastro
   * que lo permita. Nunca lo borra. Odoo no impide anular uno que cambia justo después de esa lectura:
   * quien llama debe volver a comprobar el pago.
   */
  anular(p: Pick<PedidoSinPagar, "id" | "paymentReference">): Promise<ResultadoAnular>;
}

/** Contrato que cumple cada origen de datos comerciales. */
export interface CommerceProvider {
  readonly name: "seed" | "odoo";
  loadCatalog(): Promise<Catalog>;
  createOrder(input: CreateOrderInput): Promise<Order>;
  /** Pedidos web sin pagar creados desde esa fecha, contados hasta `maximo`. Lanza si no pudo leerlos. */
  contarPendientes(desde: Date, maximo: number): Promise<number>;
  getOrder(ref: string): Promise<Order | null>;
  /** Correo del comprador, que `getOrder` no trae. Solo lo necesita la pasarela de tarjeta. */
  getCustomerEmail(ref: string): Promise<string | null>;
  attachPayment(ref: string, payment: PaymentRecord): Promise<void>;
  /** Idempotente: confirmar dos veces no duplica efectos. */
  markPaid(ref: string, payment: PagoConfirmado): Promise<Order>;
  /**
   * Deja en la orden un pago que no la confirmó, para que lo revise una persona. Obligatorio: lanza
   * si no pudo guardarlo. Devuelve `false` si esa transacción ya estaba registrada como pago.
   */
  recordUnmatchedPayment(ref: string, payment: PagoSinAplicar): Promise<boolean>;
  /** Lee solo esta orden. Lanza si no pudo: una lectura fallida no es «sin cobros». */
  cobrosAnotados(ref: string): Promise<CobrosAnotados>;
  /** Pagos que `recordUnmatchedPayment` dejó anotados desde esa fecha. Lanza si no pudo leerlos. */
  contarPagosPorRevisar(desde: Date): Promise<number>;
  /**
   * De estos pagos, las transacciones que ya no necesitan nada: confirmaron su propia orden, que sigue
   * confirmada, o están anotadas en ella para revisión. Solo lee. Ante la duda omite el pago; lanza si no
   * pudo leer todo. No compara montos: eso le toca a quien llama.
   */
  pagosAnotados(provider: string, pagos: { ref: string; transactionId: string }[]): Promise<Set<string>>;
  readonly limpieza?: LimpiezaPedidos;
  createLead(input: LeadInput): Promise<void>;
  getExchangeRate(): Promise<ExchangeRate>;
}
