import { connection } from "next/server";
import { getConfig } from "@/lib/config";

/**
 * Solo producción se indexa. No se usa `Disallow` para lo que no debe indexarse: el
 * rastreador tiene que poder entrar para leer el `noindex` (la cabecera X-Robots-Tag de
 * `proxy.ts` fuera de producción; la etiqueta de carrito, pago y búsqueda en producción).
 */
export async function GET() {
  await connection();
  const c = getConfig();
  const cuerpo =
    c.APP_ENV === "production"
      ? `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${new URL("/sitemap.xml", c.SITE_URL)}\n`
      : "User-agent: *\nDisallow: /api/\n";
  return new Response(cuerpo, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
