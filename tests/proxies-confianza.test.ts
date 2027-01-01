import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { construirConfig, reiniciarConfig } from "@/lib/config";
import { limitar } from "@/lib/http";
import { ipCliente, MAX_VENTANAS, permitir } from "@/lib/security/rate-limit";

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

  it("límite conocido: con más saltos que proxies reales, se falsifica también a través del proxy", () => {
    expect(ipCliente(xff(`9.9.9.9, ${CLIENTE}, ${CDN}`), 2)).toBe("9.9.9.9");
  });

  it("un valor que no es una IP no crea un cupo propio", () => {
    for (const v of ["texto-libre", "x".repeat(14_000), "1.2.3.4:5678", "999.1.1.1"]) {
      expect(ipCliente(xff(`${v}, ${CDN}`), 1), v.slice(0, 20)).toBe("desconocida");
    }
    expect(admitidas("1", [`aaa, ${CDN}`, `bbb, ${CDN}`])).toBe(1);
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

describe("memoria del límite de solicitudes", () => {
  const mapa = () => (globalThis as unknown as { __walisumaLimites: Map<string, unknown> }).__walisumaLimites;
  beforeEach(() => mapa().clear());

  it("cada uso tiene su memoria: llenarla de tokens no reinicia un cupo por IP ni el tope de emisiones", () => {
    const ahora = 3_000_000;
    expect(permitir("qr:a", 1, 600_000, ahora)).toBe(true);
    expect(permitir("misma", 1, 600_000, ahora, "emisiones")).toBe(true);
    for (let i = 0; i < MAX_VENTANAS + 50; i++) permitir(`t${i}`, 1, 600_000, ahora, "tokens");
    for (let i = 0; i < MAX_VENTANAS - 1; i++) permitir(`ip${i}`, 1, 600_000, ahora);
    expect(permitir("qr:a", 1, 600_000, ahora)).toBe(false);
    expect(permitir("misma", 1, 600_000, ahora, "emisiones")).toBe(false);
    // La misma clave en otra memoria es otro contador.
    expect(permitir("misma", 1, 600_000, ahora, "tokens")).toBe(true);
  });

  it("nunca guarda más ventanas que el tope y expulsa primero las más antiguas", () => {
    const ahora = 1_000_000;
    permitir("renovada", 1, 1, ahora - 10);
    for (let i = 0; i < MAX_VENTANAS - 1; i++) permitir(`k${i}`, 1, 600_000, ahora);
    permitir("renovada", 1, 600_000, ahora); // vencida: vuelve a entrar como la más nueva
    for (let i = 0; i < 500; i++) permitir(`nueva${i}`, 1, 600_000, ahora);
    expect(mapa().size).toBe(MAX_VENTANAS);
    expect(mapa().has("k0")).toBe(false);
    expect(mapa().has("renovada")).toBe(true);
    expect(mapa().has("nueva499")).toBe(true);
  });

  it("el barrido respeta la duración de cada ventana: una de 60 s no reinicia un cupo de 10 min", () => {
    const inicio = 2_000_000;
    for (let i = 0; i < MAX_VENTANAS - 1; i++) permitir(`estado:${i}`, 90, 60_000, inicio);
    expect(permitir("checkout:a", 1, 600_000, inicio)).toBe(true);
    // A los 61 s una solicitud de otra ruta supera el tope y dispara el barrido.
    permitir("estado:otra", 90, 60_000, inicio + 61_000);
    expect(mapa().size).toBe(2);
    expect(permitir("checkout:a", 1, 600_000, inicio + 61_000)).toBe(false);
    expect(permitir("checkout:a", 1, 600_000, inicio + 600_000)).toBe(true);
  });
});
