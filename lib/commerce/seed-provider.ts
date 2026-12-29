import { randomBytes } from "node:crypto";
import catalogoSemilla from "@/data/seed/catalog.json";
import type { Config } from "../config";
import type {
  Catalog,
  CommerceProvider,
  CreateOrderInput,
  ExchangeRate,
  LeadInput,
  Order,
  PaymentRecord,
  PagoConfirmado,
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
}

const g = globalThis as unknown as { __walisumaOrdenes?: Map<string, OrdenSemilla> };
const ordenes = (g.__walisumaOrdenes ??= new Map());

export function generarReferencia(fecha = new Date()): string {
  const d = fecha.toISOString().slice(0, 10).replace(/-/g, "");
  return `WS-${d}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

const copiar = (o: OrdenSemilla): Order => {
  const { pagos, ...orden } = o;
  void pagos;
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
    };
    ordenes.set(ref, orden);
    return copiar(orden);
  }

  async getOrder(ref: string): Promise<Order | null> {
    const o = ordenes.get(ref);
    return o ? copiar(o) : null;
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

  async createLead(l: LeadInput): Promise<void> {
    // Sin CRM en modo semilla: se registra en el log estructurado (sin el mensaje completo).
    console.info(JSON.stringify({ severity: "INFO", message: "Contacto web recibido (modo semilla)", asunto: l.subject, email: l.email }));
  }

  async getExchangeRate(): Promise<ExchangeRate> {
    return { usdToBob: this.c.EXCHANGE_RATE_USD_BOB, source: "fixed", at: new Date().toISOString(), effectiveDate: null, stale: false };
  }
}
