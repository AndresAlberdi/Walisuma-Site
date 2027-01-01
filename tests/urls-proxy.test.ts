import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MATERIALES } from "@/lib/content/sitio";
import nextConfig from "@/next.config";
import { config, proxy } from "@/proxy";

const pedir = (ruta: string) => proxy(new NextRequest(new URL(ruta, "https://walisuma.bo"), { nextConfig: { trailingSlash: true } }));
const destino = (ruta: string) => pedir(ruta).headers.get("x-middleware-rewrite");

afterEach(() => vi.unstubAllEnvs());

describe("fichas de material", () => {
  it.each(MATERIALES.map((m) => m.slug))("deja pasar %s", (slug) => {
    expect(destino(`/portfolio-item/${slug}/`)).toBeNull();
  });

  it("manda un material inexistente a una ruta que no existe (404)", () => {
    expect(destino("/portfolio-item/seda/")).toBe("https://walisuma.bo/_no-encontrado/");
  });

  it("no toca productos ni categorías", () => {
    expect(destino("/product/no-existe/")).toBeNull();
    expect(destino("/product-category/no-existe/")).toBeNull();
  });
});

describe("X-Robots-Tag", () => {
  it.each(["staging", "local", ""])("impide indexar con APP_ENV=«%s»", (ambiente) => {
    vi.stubEnv("APP_ENV", ambiente);
    expect(pedir("/tienda/").headers.get("x-robots-tag")).toBe("noindex");
    expect(pedir("/portfolio-item/seda/").headers.get("x-robots-tag")).toBe("noindex");
  });

  it("no la envía en producción y se decide en cada solicitud", () => {
    vi.stubEnv("APP_ENV", "staging");
    expect(pedir("/").headers.has("x-robots-tag")).toBe(true);
    vi.stubEnv("APP_ENV", "production");
    expect(pedir("/").headers.has("x-robots-tag")).toBe(false);
  });

  it("cubre páginas, fotos y archivos; no la API ni lo compilado", () => {
    const aplica = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig, url });
    for (const url of ["/", "/tienda/", "/robots.txt", "/media/sitio/slider-1.jpg", "/api/media/odoo/producto/1/2/"]) expect(aplica(url), url).toBe(true);
    for (const url of ["/api/checkout/", "/api/pagos/webhook/libelula/i1/f1/", "/_next/static/chunks/a.js"]) expect(aplica(url), url).toBe(false);
  });
});
