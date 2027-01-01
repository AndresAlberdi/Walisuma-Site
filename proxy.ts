import { NextResponse } from "next/server";

/**
 * Fuera de producción, nada se indexa. Se decide aquí y no en `next.config.ts` porque
 * sus cabeceras quedan fijadas al compilar y la misma imagen sirve a todos los ambientes.
 */
export function proxy() {
  const respuesta = NextResponse.next();
  if (process.env.APP_ENV !== "production") respuesta.headers.set("X-Robots-Tag", "noindex");
  return respuesta;
}

/** La API queda fuera (no duplicar el cuerpo de los avisos de pago), salvo las fotos de productos. */
export const config = { matcher: ["/((?!_next/static|api/(?!media/)).*)"] };
