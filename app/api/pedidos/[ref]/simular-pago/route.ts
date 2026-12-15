import { dependencias } from "@/lib/checkout";
import { consultarEstado, resumenPublico, separarReferenciaPago } from "@/lib/checkout/servicio";
import { getConfig } from "@/lib/config";
import { error, json, manejar, mismoOrigen } from "@/lib/http";
import { esSimulado } from "@/lib/payments";
import { autorizarOrden } from "@/lib/pedidos-api";

/** Solo con el proveedor simulado y fuera de producción: marca el QR vigente como pagado. */
export const POST = manejar(async (req: Request, ctx: RouteContext<"/api/pedidos/[ref]/simular-pago">) => {
  const d = dependencias();
  if (!esSimulado(d.payments) || getConfig().APP_ENV === "production") return error("No disponible", 404);
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  const ref = await autorizarOrden(req, ctx.params);
  const orden = await d.commerce.getOrder(ref);
  const r = separarReferenciaPago(orden?.paymentReference ?? null);
  if (!r) return error("La orden no tiene un QR vigente", 409);
  await d.payments.simularPago(r.tx);
  return json(resumenPublico(await consultarEstado(d, ref)));
});
