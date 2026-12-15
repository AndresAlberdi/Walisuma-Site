import { dependencias } from "@/lib/checkout";
import { procesarEvento } from "@/lib/checkout/servicio";
import { error, json, leerTexto, manejar, registrar } from "@/lib/http";

/**
 * Notificación servidor a servidor del proveedor de pagos. La autenticidad la verifica
 * el proveedor (firma HMAC, certificado o el mecanismo que defina el banco); solo se
 * confirma la orden si la transacción notificada es la vigente de esa orden.
 */
export const POST = manejar(async (req: Request, ctx: RouteContext<"/api/pagos/webhook/[proveedor]">) => {
  const { proveedor } = await ctx.params;
  const d = dependencias();
  if (proveedor !== d.payments.id) return error("Proveedor desconocido", 404);
  const cuerpo = await leerTexto(req, 65_536);
  let evento;
  try {
    evento = await d.payments.parseWebhook(cuerpo, req.headers);
  } catch (e) {
    registrar("WARNING", "Webhook de pago rechazado", { proveedor, motivo: (e as Error).message });
    return error("No autorizado", 401);
  }
  const r = await procesarEvento(d, evento);
  registrar("INFO", "Webhook de pago procesado", { proveedor, tx: evento.transactionId, estado: evento.status, confirmada: Boolean(r) });
  return json({ ok: true });
});
