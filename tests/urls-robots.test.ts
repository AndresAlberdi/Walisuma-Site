import { afterEach, describe, expect, it, vi } from "vitest";
import { metadata as buscar } from "@/app/buscar/page";
import { metadata as carrito } from "@/app/carrito/page";
import { metadata as pago } from "@/app/pago/page";
import { metadata as pedido } from "@/app/pago/pedido/[ref]/page";
import { GET } from "@/app/robots.txt/route";
import { reiniciarConfig } from "@/lib/config";

vi.mock("next/server", () => ({ connection: async () => {} }));

async function robots(ambiente: Record<string, string>) {
  for (const [k, v] of Object.entries(ambiente)) vi.stubEnv(k, v);
  reiniciarConfig();
  return (await GET()).text();
}

afterEach(() => {
  vi.unstubAllEnvs();
  reiniciarConfig();
});

describe("robots.txt y noindex", () => {
  it("fuera de producción deja rastrear, para que se lea el noindex, y no anuncia el mapa", async () => {
    const texto = await robots({ APP_ENV: "local" });
    expect(texto).toBe("User-agent: *\nDisallow: /api/\n");
  });

  it("en producción no bloquea las páginas que llevan noindex", async () => {
    const texto = await robots({
      APP_ENV: "production",
      SITE_URL: "https://walisuma.bo",
      ORDER_TOKEN_SECRET: "x".repeat(32),
      PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: "true",
      TURNSTILE_DISABLED_IN_PRODUCTION: "true",
      COMMERCE_PROVIDER: "odoo",
      ODOO_URL: "https://odoo.invalid",
      ODOO_DB: "prueba",
      ODOO_API_KEY: "x".repeat(32),
    });
    expect(texto).toContain("Allow: /\n");
    expect(texto).toContain("Sitemap: https://walisuma.bo/sitemap.xml");
    for (const ruta of ["/carrito/", "/pago/", "/buscar/"]) expect(texto).not.toContain(`Disallow: ${ruta}`);
    for (const m of [buscar, carrito, pago, pedido]) expect(m.robots).toMatchObject({ index: false });
  });
});
