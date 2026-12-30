import { dependencias } from "@/lib/checkout";
import { esquemaCheckout, iniciarCheckout } from "@/lib/checkout/servicio";
import { getConfig } from "@/lib/config";
import { error, json, leerJson, limitar, manejar, mismoOrigen, registrar, validar } from "@/lib/http";
import { tokenOrden } from "@/lib/security/token";

/** Crea la orden en el origen (Odoo) y emite el QR de pago en bolivianos. */
export const POST = manejar(async (req: Request) => {
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  if (!limitar(req, "checkout", 6, 10 * 60_000)) return error("Demasiados intentos. Espere unos minutos.", 429);
  const entrada = await validar(esquemaCheckout, await leerJson(req));
  const { orden, qr } = await iniciarCheckout(dependencias(), entrada);
  registrar("INFO", "Orden web creada", { ref: orden.ref, total: orden.total, moneda: orden.currency, montoBob: qr.amountBob });
  return json(
    {
      ref: orden.ref,
      token: tokenOrden(orden.ref, getConfig().orderTokenSecret, { diasVigencia: getConfig().ORDER_TOKEN_TTL_DAYS }),
      total: orden.total,
      currency: orden.currency,
      qr,
    },
    201,
  );
});
