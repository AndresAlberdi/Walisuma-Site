import "server-only";
import { catalogoCacheado, getCommerce } from "../commerce";
import { getConfig } from "../config";
import { getPayments, getProveedorPago } from "../payments";
import type { Dependencias } from "./servicio";

/** Dependencias reales del flujo de compra (inyectadas en los Route Handlers). */
export function dependencias(): Dependencias {
  const c = getConfig();
  return {
    commerce: getCommerce(),
    payments: getPayments(),
    proveedorPago: getProveedorPago,
    catalogo: catalogoCacheado,
    envios: c.SHIPPING_METHODS,
    minutosQr: c.PAYMENT_QR_EXPIRY_MINUTES,
  };
}
