import { dependencias } from "@/lib/checkout";
import { ErrorNegocio, iniciarTarjeta } from "@/lib/checkout/servicio";
import { error, json, limitar, manejar, mismoOrigen } from "@/lib/http";
import { autorizarOrden } from "@/lib/pedidos-api";
import { exigirAntiBot, exigirTokenAntiBot } from "@/lib/security/turnstile";

/** Prepara el pago con tarjeta y devuelve la dirección de la pasarela. Con la tarjeta apagada no existe. */
export const POST = manejar(async (req: Request, ctx: RouteContext<"/api/pedidos/[ref]/tarjeta">) => {
  const d = dependencias();
  if (!d.tarjeta) return error("No disponible", 404);
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  const ref = await autorizarOrden(req, ctx.params);
  exigirTokenAntiBot(req);
  if (!limitar(req, `tarjeta:${ref}`, 5, 10 * 60_000)) return error("Demasiados intentos con tarjeta. Espere unos minutos.", 429);
  await exigirAntiBot(req, "tarjeta");
  const orden = await d.commerce.getOrder(ref);
  if (!orden) throw new ErrorNegocio("Orden no encontrada", 404);
  return json(await iniciarTarjeta(d, orden));
});
