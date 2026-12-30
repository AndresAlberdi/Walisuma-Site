import "server-only";
import { getConfig } from "../config";
import { ManejoQrProvider } from "./manejoqr";
import { MockQrProvider } from "./mock";
import type { ProveedorPago, QrPaymentProvider } from "./types";

let instancia: QrPaymentProvider | null = null;

/** Proveedor de cobro QR según PAYMENT_PROVIDER. La validación de config impide «mock» en producción. */
export function getPayments(): QrPaymentProvider {
  if (instancia) return instancia;
  const c = getConfig();
  switch (c.PAYMENT_PROVIDER) {
    case "mock":
      instancia = new MockQrProvider(c.PAYMENT_WEBHOOK_SECRET);
      break;
    case "manejoqr":
      // La validación de config exige URL, token y secreto del aviso con este proveedor.
      instancia = new ManejoQrProvider({
        baseUrl: c.MANEJOQR_API_URL!,
        token: c.MANEJOQR_API_TOKEN!,
        secretoAviso: c.PAYMENT_WEBHOOK_SECRET,
        timeoutMs: c.MANEJOQR_TIMEOUT_MS,
        maxEmisionesPorHora: c.MANEJOQR_MAX_QR_POR_HORA,
        produccion: c.APP_ENV === "production",
      });
      break;
  }
  return instancia!;
}

/** Proveedor configurado que emitió un cobro, según la referencia de la orden; `null` si no lo está. */
export function getProveedorPago(id: string): ProveedorPago | null {
  const qr = getPayments();
  return qr.id === id ? qr : null;
}

export function esSimulado(p: QrPaymentProvider): p is MockQrProvider {
  return p instanceof MockQrProvider;
}
