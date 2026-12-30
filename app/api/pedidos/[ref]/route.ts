import { dependencias } from "@/lib/checkout";
import { consultarEstado, resumenPublico } from "@/lib/checkout/servicio";
import { error, json, limitar, manejar } from "@/lib/http";
import { autorizarOrden } from "@/lib/pedidos-api";

/** Estado de la orden y del pago; si el proveedor informa el pago, confirma la orden. */
export const GET = manejar(async (req: Request, ctx: RouteContext<"/api/pedidos/[ref]">) => {
  if (!limitar(req, "estado", 90, 60_000)) return error("Demasiadas solicitudes", 429);
  const ref = await autorizarOrden(req, ctx.params);
  const d = dependencias();
  return json(resumenPublico(await consultarEstado(d, ref), d.tarjeta));
});
