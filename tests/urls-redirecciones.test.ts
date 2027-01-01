import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import catalogoJson from "@/data/seed/catalog.json";
import nextConfig from "@/next.config";

const NUEVAS: [string, string][] = [
  ["/product-category/carteras-billeteras/carteras", "/product-category/carteras/"],
  ["/product-category/carteras-billeteras/billeteras", "/product-category/billeteras/"],
  ["/product-category/sin_categoria", "/tienda/"],
  ["/category/cuidado-de-productos", "/noticias/"],
  ["/category/cuidado-de-productos/productos-de-alpaca", "/noticias/"],
  ["/portfolio-category/materiales", "/materiales/"],
  ["/portfolio-item", "/materiales/"],
];

/** Estas fichas de WordPress esperan una decisión: no se redirigen todavía. */
const PENDIENTES = ["bufanda-circular-ingles", "chompa-a-rayas", "chompa-basica-purple", "chompa-basica-red", "chompa-basica-yellow"];

const redirecciones = async () => nextConfig.redirects!();
const existeDestino = (destino: string) => {
  const categoria = /^\/product-category\/([^/]+)\/$/.exec(destino)?.[1];
  if (categoria) return catalogoJson.categories.some((c) => c.slug === categoria);
  return existsSync(join(process.cwd(), "app", destino, "page.tsx"));
};

describe("redirecciones de las URL de WordPress", () => {
  it.each(NUEVAS)("%s va de forma permanente a %s", async (source, destination) => {
    expect(await redirecciones()).toContainEqual({ source, destination, permanent: true });
    expect(existeDestino(destination)).toBe(true);
  });

  it("no forman cadenas: ningún destino es a su vez origen", async () => {
    // Las de consulta (`has`) no cuentan: `/?s=` no afecta a quien llega a `/` sin ella.
    const todas = (await redirecciones()).filter((r) => !r.has);
    const origenes = new Set(todas.map((r) => r.source));
    for (const r of todas) {
      expect(r.destination.endsWith("/")).toBe(true);
      expect(origenes.has(r.destination.replace(/(?<=.)\/$/, ""))).toBe(false);
    }
  });

  it("no redirigen los productos pendientes de decisión", async () => {
    const origenes = (await redirecciones()).map((r) => r.source);
    for (const slug of PENDIENTES) expect(origenes.some((o) => o.includes(slug))).toBe(false);
  });
});
