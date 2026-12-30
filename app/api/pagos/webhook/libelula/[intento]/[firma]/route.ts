import { registrarAlerta } from "@/lib/alertas";
import { dependencias } from "@/lib/checkout";
import { procesarEvento } from "@/lib/checkout/servicio";
import { error, json, limitar, manejar, registrar } from "@/lib/http";
import type { EventoPago } from "@/lib/payments/types";
import { permitir } from "@/lib/security/rate-limit";

function decodificar(texto: string): string {
  try {
    return decodeURIComponent(texto);
  } catch {
    return "";
  }
}

/**
 * Aviso de pago de Libélula. No trae firma ni estado: la dirección lleva una firma propia y el aviso
 * solo dispara la consulta, que es la que confirma. La consulta (`?transaction_id=…`) se ignora.
 */
const atender = manejar(async (req: Request, ctx: RouteContext<"/api/pagos/webhook/libelula/[intento]/[firma]">) => {
  const d = dependencias();
  const proveedor = d.tarjeta?.proveedor;
  if (!proveedor) return error("Proveedor desconocido", 404);
  const { intento, firma } = await ctx.params;
  const tx = decodificar(intento);
  if (!proveedor.avisoAutentico(tx, firma)) {
    // Solo las firmas falsas gastan el cupo por IP: nadie puede agotar el de Libélula inventando su dirección.
    return limitar(req, "aviso-tarjeta", 60, 60_000) ? error("No autorizado", 401) : error("Demasiadas solicitudes", 429);
  }
  if (!permitir(`aviso-tarjeta:${tx}`, 10, 60_000)) return error("Demasiadas solicitudes", 429);

  let pago: EventoPago | undefined;
  let r;
  try {
    pago = await proveedor.consultarAhora(tx);
    r = await procesarEvento(d, pago, proveedor);
  } catch (e) {
    registrarAlerta("aviso_pago_fallido", { ref: pago?.orderRef ?? proveedor.refDe(tx), proveedor: proveedor.id, tx, motivo: "error_al_procesar" });
    throw e;
  }
  const sinPago = (p: EventoPago) => p.status !== "paid" && !p.inReview;
  if (sinPago(pago) || (r?.pago && sinPago(r.pago))) {
    // Quizá la pasarela aún no refleja el pago que avisa: con un 5xx puede volver a avisar.
    registrar("WARNING", "Aviso de tarjeta sin pago en la consulta", { proveedor: proveedor.id, tx, estado: pago.status });
    return error("El pago todavía no consta", 503);
  }
  registrar("INFO", "Aviso de tarjeta procesado", { proveedor: proveedor.id, tx, confirmada: r?.orden.status === "paid" });
  return json({ ok: true });
});

export { atender as GET, atender as POST };
