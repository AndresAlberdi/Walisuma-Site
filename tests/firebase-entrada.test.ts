import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reiniciarConfig } from "@/lib/config";
import { mismoOrigen } from "@/lib/http";

const { hosting } = JSON.parse(readFileSync("infra/firebase/firebase.json", "utf8"));
const manifiesto = readFileSync(".devsecops.yml", "utf8");
const valores = (clave: string) => [...manifiesto.matchAll(new RegExp(`^\\s+${clave}: (\\S+)$`, "gm"))].map((m) => m[1]);

describe("Firebase Hosting como entrada", () => {
  it("todo el tráfico va al servicio y la región que declara el manifiesto en ambos ambientes", () => {
    expect(manifiesto).toContain("hosting_entrada: { ruta: ./infra/firebase/ }");
    expect(valores("servicio")).toHaveLength(2);
    expect(valores("region")).toHaveLength(2);
    expect(hosting.rewrites).toEqual([{ source: "**", run: { serviceId: valores("servicio")[0], region: valores("region")[0] } }]);
    expect(new Set(valores("servicio")).size).toBe(1);
    expect(new Set(valores("region")).size).toBe(1);
  });

  it("no publica archivos que tapen rutas del sitio: los estáticos ganan a la reescritura", () => {
    const publicados = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "infra/firebase/public"], { encoding: "utf8" });
    expect(publicados.trim()).toBe("infra/firebase/public/404.html");
  });

  it("no redirige ni agrega cabeceras a lo que responde la aplicación", () => {
    expect(Object.keys(hosting).sort()).toEqual(["headers", "public", "rewrites"]);
    expect(hosting.headers.map((h: { source: string }) => h.source)).toEqual(["/404.html"]);
  });
});

describe("mismo origen detrás de un proxy", () => {
  const SITIO = "https://walisuma.test";
  const pedir = (headers: Record<string, string>) => mismoOrigen(new Request("https://interno.test/api/", { headers }));
  const conSitio = () => {
    vi.stubEnv("SITE_URL", SITIO);
    reiniciarConfig();
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    reiniciarConfig();
  });

  it("acepta el dominio configurado aunque el proxy cambie Host, y la llamada directa al servicio", () => {
    conSitio();
    expect(pedir({ origin: SITIO, host: "servicio.run.test" })).toBe(true);
    expect(pedir({ origin: "https://servicio.run.test", host: "servicio.run.test" })).toBe(true);
  });

  it("no confía en X-Forwarded-Host, que cualquiera puede enviar", () => {
    conSitio();
    expect(pedir({ origin: "https://ajeno.test", host: "servicio.run.test", "x-forwarded-host": "ajeno.test" })).toBe(false);
  });
});
