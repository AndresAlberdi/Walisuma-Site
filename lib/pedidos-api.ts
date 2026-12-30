import "server-only";
import { getConfig } from "./config";
import { ErrorNegocio } from "./checkout/servicio";
import { CABECERA_TOKEN_PEDIDO } from "./pedido-token";
import { tokenOrdenValido } from "./security/token";

const REF_VALIDA = /^[A-Za-z0-9/_-]{3,40}$/;

/**
 * Valida la referencia y el token de acceso a una orden. El token llega en la cabecera
 * `x-pedido-token`, que no queda en los registros de solicitudes; `?t=` se acepta solo por
 * compatibilidad con pestañas abiertas antes del cambio (código anterior al 30/12/2026).
 * RETIRAR la lectura de `?t=` a más tardar el 31/01/2027 o 14 días después del pase a
 * producción, lo que ocurra primero (revisión de seguridad del 30/12/2026).
 */
export async function autorizarOrden(req: Request, params: Promise<{ ref: string }>): Promise<string> {
  const { ref: crudo } = await params;
  const ref = decodeURIComponent(crudo);
  const token = req.headers.get(CABECERA_TOKEN_PEDIDO) || new URL(req.url).searchParams.get("t");
  if (!REF_VALIDA.test(ref) || !tokenOrdenValido(ref, token, getConfig().orderTokenSecret)) {
    // Misma respuesta para «no existe» y «sin permiso»: no revela qué órdenes existen.
    throw new ErrorNegocio("Orden no encontrada", 404);
  }
  return ref;
}
