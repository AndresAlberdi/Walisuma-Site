import { afterEach, describe, expect, it, vi } from "vitest";
import { construirConfig, reiniciarConfig } from "@/lib/config";
import { limitar } from "@/lib/http";
import { ipCliente } from "@/lib/security/rate-limit";

const CLIENTE = "200.87.1.1";
const CDN = "151.101.1.1";
const xff = (valor: string) => new Headers({ "x-forwarded-for": valor });
const solicitud = (valor?: string) =>
  new Request("https://walisuma.test/", valor ? { headers: { "x-forwarded-for": valor } } : undefined);

/** Cuántas de estas solicitudes pasan con un cupo de 1, con los saltos indicados. */
function admitidas(saltos: string | undefined, cadenas: string[]): number {
  if (saltos !== undefined) vi.stubEnv("TRUSTED_PROXY_HOPS", saltos);
  reiniciarConfig();
  const ambito = `proxies-${Math.random()}`;
  return cadenas.filter((c) => limitar(solicitud(c), ambito, 1, 60_000)).length;
}

afterEach(() => {
  vi.unstubAllEnvs();
  reiniciarConfig();
});

describe("proxies de confianza en el límite por IP", () => {
  it("sin saltos usa el último valor, el que agrega Cloud Run", () => {
    expect(ipCliente(xff(`1.1.1.1, ${CLIENTE}`))).toBe(CLIENTE);
    expect(ipCliente(xff(`1.1.1.1, ${CLIENTE}`), 0)).toBe(CLIENTE);
  });

  it("descarta tantos valores finales como proxies propios", () => {
    expect(ipCliente(xff(`${CLIENTE}, ${CDN}`), 1)).toBe(CLIENTE);
    expect(ipCliente(xff(`9.9.9.9, ${CLIENTE}, ${CDN}`), 1)).toBe(CLIENTE);
    expect(ipCliente(xff(`9.9.9.9, ${CLIENTE}, 10.0.0.1, ${CDN}`), 2)).toBe(CLIENTE);
    expect(ipCliente(xff(`2001:db8:1:2::9, ${CDN}`), 1)).toBe("2001:db8:1:2::/64");
  });

  it("con una cadena más corta que los saltos usa el primer valor, y sin cabecera no falla", () => {
    expect(ipCliente(xff(CLIENTE), 1)).toBe(CLIENTE);
    expect(ipCliente(xff(`${CLIENTE}, ${CDN}`), 3)).toBe(CLIENTE);
    expect(ipCliente(new Headers(), 1)).toBe("desconocida");
    expect(ipCliente(xff(`, ${CDN}`), 1)).toBe("desconocida");
  });

  it("por defecto, cambiar los valores que envía el visitante no da un cupo nuevo", () => {
    expect(admitidas(undefined, [`1.1.1.1, ${CLIENTE}`, `2.2.2.2, ${CLIENTE}`])).toBe(1);
  });

  it("detrás de un proxy, dos clientes comparten cupo con 0 saltos y lo tienen propio con 1", () => {
    const dosClientes = [`${CLIENTE}, ${CDN}`, `200.87.1.2, ${CDN}`];
    expect(admitidas("0", dosClientes)).toBe(1);
    expect(admitidas("1", dosClientes)).toBe(2);
  });

  it("detrás de un proxy, un cliente no obtiene otro cupo anteponiendo valores falsos", () => {
    expect(admitidas("1", [`1.1.1.1, ${CLIENTE}, ${CDN}`, `2.2.2.2, ${CLIENTE}, ${CDN}`])).toBe(1);
  });

  it("límite conocido: con 1 salto, una llamada directa a Cloud Run puede falsificar la IP", () => {
    expect(admitidas("1", [`1.1.1.1, ${CLIENTE}`, `2.2.2.2, ${CLIENTE}`])).toBe(2);
  });

  it("TRUSTED_PROXY_HOPS vale 0 por defecto y se acota a enteros de 0 a 3", () => {
    expect(construirConfig({}).TRUSTED_PROXY_HOPS).toBe(0);
    expect(construirConfig({ TRUSTED_PROXY_HOPS: "" }).TRUSTED_PROXY_HOPS).toBe(0);
    expect(construirConfig({ TRUSTED_PROXY_HOPS: "1" }).TRUSTED_PROXY_HOPS).toBe(1);
    for (const v of ["-1", "4", "1.5", "uno"]) {
      expect(() => construirConfig({ TRUSTED_PROXY_HOPS: v }), v).toThrow(/TRUSTED_PROXY_HOPS/);
    }
  });
});
