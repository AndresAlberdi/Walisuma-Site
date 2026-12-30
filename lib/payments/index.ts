import "server-only";
import { getConfig, type Config } from "../config";
import { LibelulaClient } from "./libelula";
import { ManejoQrProvider } from "./manejoqr";
import { MockQrProvider } from "./mock";
import type { CardPaymentProvider, ProveedorPago, QrPaymentProvider } from "./types";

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

export interface TarjetaConectada {
  proveedor: CardPaymentProvider;
  siteUrl: string;
}

/** Cobro con tarjeta según CARD_PAYMENT_PROVIDER; `null` si está apagado. La config ya validó lo demás. */
export function crearTarjeta(c: Config): TarjetaConectada | null {
  if (!c.CARD_PAYMENT_PROVIDER) return null;
  const proveedor = new LibelulaClient({ appkey: c.LIBELULA_APPKEY!, secretoAviso: c.LIBELULA_AVISO_SECRETO!, ambiente: c.APP_ENV });
  return { proveedor, siteUrl: c.SITE_URL };
}

let tarjeta: TarjetaConectada | null | undefined;

/** Una sola instancia: recuerda los estados recientes y las fallas de la pasarela. */
export function getTarjeta(): TarjetaConectada | null {
  return (tarjeta ??= crearTarjeta(getConfig()));
}

/** Proveedor configurado que emitió un cobro, según la referencia de la orden; `null` si no lo está. */
export function getProveedorPago(id: string): ProveedorPago | null {
  const qr = getPayments();
  if (qr.id === id) return qr;
  const card = getTarjeta()?.proveedor;
  return card?.id === id ? card : null;
}

export function esSimulado(p: QrPaymentProvider): p is MockQrProvider {
  return p instanceof MockQrProvider;
}
