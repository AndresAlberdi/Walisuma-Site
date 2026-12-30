import { z } from "zod";
import { dependencias } from "@/lib/checkout";
import { ErrorNegocio, consultarEstado, resumenPublico, separarReferenciaPago } from "@/lib/checkout/servicio";
import { getConfig } from "@/lib/config";
import { error, json, leerTexto, manejar, mismoOrigen, validar } from "@/lib/http";
import { esSimulado } from "@/lib/payments";
import { autorizarOrden } from "@/lib/pedidos-api";

/** Un monto distinto del solicitado deja el pago en revisión: sirve para probar la alerta. */
const esquema = z.strictObject({ montoBob: z.number().positive().max(1_000_000).multipleOf(0.01).optional() });

async function leerCuerpo(req: Request) {
  const texto = await leerTexto(req, 1024);
  if (!texto) return {};
  try {
    return await validar(esquema, JSON.parse(texto));
  } catch (e) {
    if (e instanceof SyntaxError) throw new ErrorNegocio("Cuerpo JSON inválido");
    throw e;
  }
}

/** Solo con el proveedor simulado y fuera de producción: marca el QR vigente como pagado. */
export const POST = manejar(async (req: Request, ctx: RouteContext<"/api/pedidos/[ref]/simular-pago">) => {
  const d = dependencias();
  if (!esSimulado(d.payments) || getConfig().APP_ENV === "production") return error("No disponible", 404);
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  const ref = await autorizarOrden(req, ctx.params);
  const { montoBob } = await leerCuerpo(req);
  const orden = await d.commerce.getOrder(ref);
  const r = separarReferenciaPago(orden?.paymentReference ?? null);
  if (!r) return error("La orden no tiene un QR vigente", 409);
  await d.payments.simularPago(r.tx, montoBob);
  return json(resumenPublico(await consultarEstado(d, ref)));
});
