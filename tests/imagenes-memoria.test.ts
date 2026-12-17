import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

/** Con AVIF o sin MALLOC_ARENA_MAX el contenedor agota sus 512 MiB al convertir fotos y se reinicia. */
describe("conversión de fotos dentro de la memoria de Cloud Run", () => {
  it("solo genera WebP y ningún ancho mayor que las fotos de origen", () => {
    expect(nextConfig.images?.formats).toEqual(["image/webp"]);
    expect(Math.max(...(nextConfig.images?.deviceSizes ?? [Infinity]))).toBeLessThanOrEqual(1920);
  });

  it("acota la caché de fotos, que en Cloud Run ocupa memoria", () => {
    expect(nextConfig.images?.maximumDiskCacheSize).toBeLessThanOrEqual(64 * 1024 * 1024);
  });

  it("la imagen final limita las arenas de glibc y los hilos por foto", () => {
    const dockerfile = readFileSync(path.resolve(import.meta.dirname, "../Dockerfile"), "utf8");
    const etapaFinal = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(etapaFinal).toMatch(/^\s*(ENV\s+)?MALLOC_ARENA_MAX=2\b/m);
    // sharp deja de limitarse a 1 hilo cuando MALLOC_ARENA_MAX está definida.
    expect(etapaFinal).toMatch(/^\s*(ENV\s+)?VIPS_CONCURRENCY=1\b/m);
  });
});
