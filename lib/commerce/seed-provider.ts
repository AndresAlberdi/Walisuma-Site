import { randomBytes } from "node:crypto";
import catalogoSemilla from "@/data/seed/catalog.json";
import type { Config } from "../config";
import type {
  Catalog,
  CobrosAnotados,
  CommerceProvider,
  CreateOrderInput,
  ExchangeRate,
  LeadInput,
  Order,
  PaymentRecord,
  PagoConfirmado,
  PagoSinAplicar,
} from "./types";

/**
 * Proveedor semilla: catálogo importado de walisuma.bo y órdenes en memoria.
 * Sirve para desarrollo, demostraciones y staging antes de conectar el Odoo productivo.
 * Las órdenes NO persisten entre reinicios ni se comparten entre instancias de Cloud Run.
 */

const CATALOGO = catalogoSemilla as unknown as Catalog & { notes?: string[] };
const CATEGORIAS_CON_IMAGEN = new Set(CATALOGO.categories.filter((c) => c.image).map((c) => c.slug));

/** Imagen local de categoría (importada del sitio original), si existe para ese slug. */
export function imagenCategoriaLocal(slug: string): string | null {
  return CATEGORIAS_CON_IMAGEN.has(slug) ? `/media/sitio/categoria-${slug}.jpg` : null;
}

interface OrdenSemilla extends Order {
  pagos: (PaymentRecord | PagoConfirmado)[];
  sinAplicar: PagoSinAplicar[];
}

const g = globalThis as unknown as { __walisumaOrdenes?: Map<string, OrdenSemilla> };
const ordenes = (g.__walisumaOrdenes ??= new Map());

export function generarReferencia(fecha = new Date()): string {
  const d = fecha.toISOString().slice(0, 10).replace(/-/g, "");
  return `WS-${d}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

const copiar = (o: OrdenSemilla): Order => {
  const { pagos, sinAplicar, ...orden } = o;
  void pagos;
  void sinAplicar;
  return structuredClone(orden);
};

export class SeedCommerceProvider implements CommerceProvider {
  readonly name = "seed" as const;
  constructor(private readonly c: Pick<Config, "EXCHANGE_RATE_USD_BOB">) {}

  async loadCatalog(): Promise<Catalog> {
    return CATALOGO;
  }

  async createOrder({ quote, customer }: CreateOrderInput): Promise<Order> {
    const ref = generarReferencia();
    const lines = quote.lines.map((l) => ({
      name: l.optionsLabel ? `${l.name} (${l.optionsLabel})` : l.name,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      subtotal: l.subtotal,
    }));
    if (quote.shipping && quote.shipping.price > 0) {
      lines.push({ name: `Envío: ${quote.shipping.label}`, quantity: 1, unitPrice: quote.shipping.price, subtotal: quote.shipping.price });
    }
    const orden: OrdenSemilla = {
      ref,
      status: "pending_payment",
      createdAt: new Date().toISOString(),
      customer: { name: customer.name, email: customer.email },
      lines,
      total: quote.total,
      currency: "USD",
      paymentReference: null,
      pagos: [],
      sinAplicar: [],
    };
    ordenes.set(ref, orden);
    return copiar(orden);
  }

  async contarPendientes(desde: Date, maximo: number): Promise<number> {
    return Math.min(maximo, [...ordenes.values()].filter((o) => o.status === "pending_payment" && new Date(o.createdAt) >= desde).length);
  }

  async getOrder(ref: string): Promise<Order | null> {
    const o = ordenes.get(ref);
    return o ? copiar(o) : null;
  }

  async getCustomerEmail(ref: string): Promise<string | null> {
    return ordenes.get(ref)?.customer.email || null;
  }

  async attachPayment(ref: string, p: PaymentRecord): Promise<void> {
    const o = ordenes.get(ref);
    if (!o) throw new Error(`Orden ${ref} no encontrada`);
    o.paymentReference = `${p.provider}:${p.transactionId}`;
    o.pagos.push(p);
  }

  async markPaid(ref: string, p: PagoConfirmado): Promise<Order> {
    const o = ordenes.get(ref);
    if (!o) throw new Error(`Orden ${ref} no encontrada`);
    if (o.status === "pending_payment") {
      o.status = "paid";
      o.pagos.push(p);
    }
    return copiar(o);
  }

  async recordUnmatchedPayment(ref: string, p: PagoSinAplicar): Promise<boolean> {
    const o = ordenes.get(ref);
    if (!o) throw new Error(`Orden ${ref} no encontrada`);
    const mismo = (x: { provider: string; transactionId: string }) => x.provider === p.provider && x.transactionId === p.transactionId;
    if (o.sinAplicar.some(mismo) || (p.reason !== "orden_anulada" && o.pagos.some((x: PaymentRecord | PagoConfirmado) => "paidAt" in x && mismo(x)))) return false;
    o.sinAplicar.push(p);
    return true;
  }

  async cobrosAnotados(ref: string): Promise<CobrosAnotados> {
    const o = ordenes.get(ref);
    if (!o) throw new Error(`Orden ${ref} no encontrada`);
    return {
      emitidos: o.pagos.flatMap((p: PaymentRecord | PagoConfirmado) =>
        "paidAt" in p ? [] : [{ medio: p.medio ?? "qr", proveedor: p.provider, tx: p.transactionId, amountBob: p.amountBob }],
      ),
      porRevisar: o.sinAplicar.map((p: PagoSinAplicar) => `${p.provider}:${p.transactionId}`),
    };
  }

  /** Sin fecha propia del pago, se usa la de la orden. */
  async contarPagosPorRevisar(desde: Date): Promise<number> {
    return [...ordenes.values()].filter((o) => new Date(o.createdAt) >= desde).reduce((n, o) => n + o.sinAplicar.length, 0);
  }

  async pagosAnotados(provider: string, pagos: { ref: string; transactionId: string }[]): Promise<Set<string>> {
    const anotado = ({ ref, transactionId }: { ref: string; transactionId: string }) => {
      const o = ordenes.get(ref);
      const mismo = (x: { provider: string; transactionId: string }) => x.provider === provider && x.transactionId === transactionId;
      return Boolean(o && (o.sinAplicar.some(mismo) || (o.status === "paid" && o.pagos.some((x: PaymentRecord | PagoConfirmado) => "paidAt" in x && mismo(x)))));
    };
    return new Set(pagos.filter(anotado).map((p) => p.transactionId));
  }

  async createLead(l: LeadInput): Promise<void> {
    // Sin CRM en modo semilla: se registra solo el asunto; sin datos personales (CLAUDE.md).
    console.info(JSON.stringify({ severity: "INFO", message: "Contacto web recibido (modo semilla)", asunto: l.subject }));
  }

  async getExchangeRate(): Promise<ExchangeRate> {
    return { usdToBob: this.c.EXCHANGE_RATE_USD_BOB, source: "fixed", at: new Date().toISOString(), effectiveDate: null, stale: false };
  }
}
