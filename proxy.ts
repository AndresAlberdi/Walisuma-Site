import { NextResponse, type NextRequest } from "next/server";
import { MATERIALES } from "@/lib/content/sitio";

const FICHA_MATERIAL = /^\/portfolio-item\/([^/]+)\/?$/;

/**
 * Lo que hay que decidir antes de que empiece la respuesta (con Cache Components, después
 * el código de estado ya es 200 y las cabeceras ya salieron):
 *
 * - Una ficha de material que no existe responde 404. La lista es contenido fijo.
 * - Fuera de producción, nada se indexa. Se decide aquí y no en `next.config.ts` porque
 *   sus cabeceras quedan fijadas al compilar y la misma imagen sirve a todos los ambientes.
 */
export function proxy(request: NextRequest) {
  const slug = FICHA_MATERIAL.exec(request.nextUrl.pathname)?.[1];
  let respuesta: NextResponse;
  if (slug && !MATERIALES.some((m) => m.slug === slug)) {
    const url = request.nextUrl.clone();
    // Una carpeta de `app/` que empieza por «_» es privada: esta ruta nunca existe.
    url.pathname = "/_no-encontrado/";
    respuesta = NextResponse.rewrite(url);
  } else {
    respuesta = NextResponse.next();
  }
  if (process.env.APP_ENV !== "production") respuesta.headers.set("X-Robots-Tag", "noindex");
  return respuesta;
}

/** La API queda fuera (no duplicar el cuerpo de los avisos de pago), salvo las fotos de productos. */
export const config = { matcher: ["/((?!_next/static|api/(?!media/)).*)"] };
