import { connection } from "next/server";
import { getConfig } from "@/lib/config";

/** Solo producción se indexa; staging y local bloquean a los rastreadores. */
export async function GET() {
  await connection();
  const c = getConfig();
  const cuerpo =
    c.APP_ENV === "production"
      ? `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /carrito/\nDisallow: /pago/\nDisallow: /buscar/\n\nSitemap: ${new URL("/sitemap.xml", c.SITE_URL)}\n`
      : "User-agent: *\nDisallow: /\n";
  return new Response(cuerpo, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
