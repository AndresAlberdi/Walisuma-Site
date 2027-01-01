import { connection } from "next/server";
import { catalogoCacheado } from "@/lib/commerce";
import { categoriaPorSlug } from "@/lib/commerce/catalog";
import { getConfig } from "@/lib/config";
import { MATERIALES } from "@/lib/content/sitio";

const escapar = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function GET() {
  await connection();
  const base = getConfig().SITE_URL.replace(/\/$/, "");
  const c = await catalogoCacheado();
  const rutas = [
    "/", "/tienda/", "/nosotros/", "/materiales/", "/contactenos/", "/noticias/", "/privacy-policy/", "/politica-de-privacidad/",
    ...MATERIALES.map((m) => `/portfolio-item/${m.slug}/`),
    ...c.categories.filter((x) => categoriaPorSlug(c, x.slug)).map((x) => `/product-category/${x.slug}/`),
    ...c.products.map((p) => `/product/${p.slug}/`),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rutas
    .map((r) => `  <url><loc>${escapar(base + r)}</loc></url>`)
    .join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
