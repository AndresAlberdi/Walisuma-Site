import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { EventoPago, QrEmitido, QrPaymentProvider, SolicitudQr } from "./types";

/**
 * Proveedor simulado: emite un QR con datos de prueba y permite marcarlo pagado
 * (botón «Simular pago» o webhook firmado). Estado en memoria del proceso.
 * Prohibido en producción salvo PAYMENTS_ALLOW_MOCK_IN_PRODUCTION=true.
 */

interface Transaccion {
  orderRef: string;
  amountBob: number;
  expiresAt: number;
  status: "pending" | "paid" | "failed";
  paidAt?: string;
}

const g = globalThis as unknown as { __walisumaPagosMock?: Map<string, Transaccion> };
const transacciones = (g.__walisumaPagosMock ??= new Map());

export const CABECERA_FIRMA = "x-walisuma-signature";

export function firmar(cuerpo: string, secreto: string): string {
  return `sha256=${createHmac("sha256", secreto).update(cuerpo).digest("hex")}`;
}

export function firmaValida(cuerpo: string, firma: string | null, secreto: string): boolean {
  if (!firma) return false;
  const esperada = Buffer.from(firmar(cuerpo, secreto));
  const recibida = Buffer.from(firma);
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}

export class MockQrProvider implements QrPaymentProvider {
  readonly id = "mock";
  constructor(
    private readonly secretoWebhook: string | undefined,
    private readonly reloj: () => number = Date.now,
  ) {}

  async createQr(s: SolicitudQr): Promise<QrEmitido> {
    const transactionId = `MOCK${randomBytes(6).toString("hex").toUpperCase()}`;
    const expiresAt = this.reloj() + s.expiresInMinutes * 60_000;
    transacciones.set(transactionId, { orderRef: s.orderRef, amountBob: s.amountBob, expiresAt, status: "pending" });
    return {
      transactionId,
      qrPayload: `WALISUMA-SIMULADO|${s.orderRef}|BOB|${s.amountBob.toFixed(2)}|${transactionId}`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async getStatus(transactionId: string): Promise<EventoPago> {
    const t = transacciones.get(transactionId);
    if (!t) return { transactionId, status: "failed" };
    if (t.status === "pending" && this.reloj() > t.expiresAt) return { transactionId, orderRef: t.orderRef, status: "expired" };
    return { transactionId, orderRef: t.orderRef, status: t.status, paidAt: t.paidAt, amountBob: t.amountBob, requestedBob: t.amountBob };
  }

  async cancel(transactionId: string): Promise<void> {
    const t = transacciones.get(transactionId);
    if (t && t.status === "pending") t.status = "failed";
  }

  /** Solo para el modo simulado: marca la transacción como pagada. */
  async simularPago(transactionId: string): Promise<EventoPago> {
    const t = transacciones.get(transactionId);
    if (!t) throw new Error("Transacción simulada inexistente");
    if (t.status === "pending" && this.reloj() <= t.expiresAt) {
      t.status = "paid";
      t.paidAt = new Date(this.reloj()).toISOString();
    }
    return this.getStatus(transactionId);
  }

  async parseWebhook(rawBody: string, headers: Headers): Promise<EventoPago> {
    if (!this.secretoWebhook) throw new Error("PAYMENT_WEBHOOK_SECRET no configurado");
    if (!firmaValida(rawBody, headers.get(CABECERA_FIRMA), this.secretoWebhook)) throw new Error("Firma inválida");
    const d = JSON.parse(rawBody) as { transactionId?: unknown; status?: unknown };
    if (typeof d.transactionId !== "string" || d.status !== "paid") throw new Error("Notificación no reconocida");
    return this.simularPago(d.transactionId);
  }
}
