import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "@/next.config";
import { config, proxy } from "@/proxy";

const pedir = () => proxy();

afterEach(() => vi.unstubAllEnvs());

describe("X-Robots-Tag", () => {
  it.each(["staging", "local", ""])("impide indexar con APP_ENV=«%s»", (ambiente) => {
    vi.stubEnv("APP_ENV", ambiente);
    expect(pedir().headers.get("x-robots-tag")).toBe("noindex");
  });

  it("no la envía en producción y se decide en cada solicitud", () => {
    vi.stubEnv("APP_ENV", "staging");
    expect(pedir().headers.has("x-robots-tag")).toBe(true);
    vi.stubEnv("APP_ENV", "production");
    expect(pedir().headers.has("x-robots-tag")).toBe(false);
  });

  it("cubre páginas, fotos y archivos; no la API ni lo compilado", () => {
    const aplica = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig, url });
    for (const url of ["/", "/tienda/", "/robots.txt", "/media/sitio/slider-1.jpg", "/api/media/producto/1/"]) expect(aplica(url), url).toBe(true);
    for (const url of ["/api/checkout/", "/api/webhooks/pagos/", "/_next/static/chunks/a.js"]) expect(aplica(url), url).toBe(false);
  });
});
