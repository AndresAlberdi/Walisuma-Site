import "server-only";
import { getConfig } from "./config";
import { ErrorNegocio } from "./checkout/servicio";
import { tokenOrdenValido } from "./security/token";

const REF_VALIDA = /^[A-Za-z0-9/_-]{3,40}$/;

/** Valida la referencia y el token de acceso a una orden (parámetro ?t=). */
export async function autorizarOrden(req: Request, params: Promise<{ ref: string }>): Promise<string> {
  const { ref: crudo } = await params;
  const ref = decodeURIComponent(crudo);
  const token = new URL(req.url).searchParams.get("t");
  if (!REF_VALIDA.test(ref) || !tokenOrdenValido(ref, token, getConfig().orderTokenSecret)) {
    // Misma respuesta para «no existe» y «sin permiso»: no revela qué órdenes existen.
    throw new ErrorNegocio("Orden no encontrada", 404);
  }
  return ref;
}
