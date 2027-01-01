import { registrarAlerta } from "@/lib/alertas";
import { dependencias } from "@/lib/checkout";
import { procesarEvento } from "@/lib/checkout/servicio";
import { error, json, leerTexto, manejar, registrar } from "@/lib/http";
import { AvisoNoReconocido } from "@/lib/payments/types";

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
    if (e instanceof AvisoNoReconocido) registrarAlerta("aviso_pago_fallido", { proveedor, motivo: "aviso_no_reconocido" });
    registrar("WARNING", "Webhook de pago rechazado", { proveedor, motivo: (e as Error).message });
    return error("No autorizado", 401);
  }
  let r;
  try {
    r = await procesarEvento(d, evento);
  } catch (e) {
    // El error responde 5xx y el proveedor reintenta; si se repite, debe verlo una persona.
    registrarAlerta("aviso_pago_fallido", { ref: evento.orderRef, proveedor, tx: evento.transactionId, motivo: "error_al_procesar" });
    throw e;
  }
  registrar("INFO", "Webhook de pago procesado", { proveedor, tx: evento.transactionId, estado: evento.status, confirmada: Boolean(r) });
  return json({ ok: true });
});
