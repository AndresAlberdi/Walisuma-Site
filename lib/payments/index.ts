import "server-only";
import { getConfig } from "../config";
import { MockQrProvider } from "./mock";
import type { QrPaymentProvider } from "./types";

let instancia: QrPaymentProvider | null = null;

/** Proveedor de cobro QR según PAYMENT_PROVIDER. La validación de config impide «mock» en producción. */
export function getPayments(): QrPaymentProvider {
  if (instancia) return instancia;
  const c = getConfig();
  switch (c.PAYMENT_PROVIDER) {
    case "mock":
      instancia = new MockQrProvider(c.PAYMENT_WEBHOOK_SECRET);
      break;
  }
  return instancia!;
}

export function esSimulado(p: QrPaymentProvider): p is MockQrProvider {
  return p instanceof MockQrProvider;
}
