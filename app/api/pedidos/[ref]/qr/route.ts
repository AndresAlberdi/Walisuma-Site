import { dependencias } from "@/lib/checkout";
import { ErrorNegocio, emitirQr } from "@/lib/checkout/servicio";
import { error, json, limitar, manejar, mismoOrigen } from "@/lib/http";
import { autorizarOrden } from "@/lib/pedidos-api";
import { exigirAntiBot, exigirTokenAntiBot } from "@/lib/security/turnstile";

/** Emite un QR nuevo (vencido o perdido); anula el anterior si el proveedor lo permite. */
export const POST = manejar(async (req: Request, ctx: RouteContext<"/api/pedidos/[ref]/qr">) => {
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  const ref = await autorizarOrden(req, ctx.params);
  exigirTokenAntiBot(req);
  if (!limitar(req, `qr:${ref}`, 5, 10 * 60_000)) return error("Demasiados QR generados. Espere unos minutos.", 429);
  await exigirAntiBot(req, "qr");
  const d = dependencias();
  const orden = await d.commerce.getOrder(ref);
  if (!orden) throw new ErrorNegocio("Orden no encontrada", 404);
  return json({ qr: await emitirQr(d, orden) });
});
