import { dependencias } from "@/lib/checkout";
import { esquemaCheckout, iniciarCheckout } from "@/lib/checkout/servicio";
import { getConfig } from "@/lib/config";
import { error, json, leerJson, limitar, manejar, mismoOrigen, registrar, validar } from "@/lib/http";
import { tokenOrdenDeConfig } from "@/lib/security/token";
import { exigirAntiBot, exigirTokenAntiBot } from "@/lib/security/turnstile";

/** Crea la orden en el origen (Odoo) y emite el QR de pago en bolivianos. */
export const POST = manejar(async (req: Request) => {
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  exigirTokenAntiBot(req);
  if (!limitar(req, "checkout", 6, 10 * 60_000)) return error("Demasiados intentos. Espere unos minutos.", 429);
  const entrada = await validar(esquemaCheckout, await leerJson(req));
  // Después de validar: el token es de un solo uso y un dato mal escrito no debe gastarlo.
  await exigirAntiBot(req, "checkout");
  const { orden, qr } = await iniciarCheckout(dependencias(), entrada);
  registrar("INFO", "Orden web creada", { ref: orden.ref, total: orden.total, moneda: orden.currency, montoBob: qr.amountBob });
  return json(
    {
      ref: orden.ref,
      token: tokenOrdenDeConfig(orden.ref, getConfig()),
      total: orden.total,
      currency: orden.currency,
      qr,
    },
    201,
  );
});
