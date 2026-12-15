import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "."),
      // `server-only` lanza un error fuera del entorno de React Server Components.
      "server-only": path.resolve(import.meta.dirname, "tests/stubs/vacio.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // La cobertura mide la lógica de dominio e integración (lib/); la UI se valida con pruebas E2E.
      include: ["lib/**/*.ts"],
      exclude: ["lib/commerce/index.ts", "lib/payments/index.ts", "lib/checkout/index.ts", "lib/**/types.ts"],
      thresholds: { lines: 70 },
    },
  },
});
