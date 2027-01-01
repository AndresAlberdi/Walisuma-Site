import { afterEach, describe, expect, it, vi } from "vitest";
import { getConfig } from "@/lib/config";
import { CABECERA_TOKEN_PEDIDO, guardarToken, ocultarTokenDePedido, rutaPedido, tokenDeUbicacion, tokenGuardado, vencimientoDeToken } from "@/lib/pedido-token";
import { ENLACE_NO_VALIDO, autorizarOrden } from "@/lib/pedidos-api";
import { tokenOrden, tokenOrdenDeConfig } from "@/lib/security/token";

describe("token del pedido en el navegador", () => {
  it("la ruta del pedido lleva el token en el fragmento, nunca en la consulta", () => {
    const ruta = rutaPedido("WS-20261230-AB12", "a+b/c=");
    expect(ruta).toBe("/pago/pedido/WS-20261230-AB12/#t=a%2Bb%2Fc%3D");
    const u = new URL(ruta, "https://walisuma.bo");
    // Lo que el navegador envía al servidor (ruta + consulta) no contiene el token.
    expect(`${u.pathname}${u.search}`).toBe("/pago/pedido/WS-20261230-AB12/");
    expect(tokenDeUbicacion(u.hash, u.search)).toEqual({ token: "a+b/c=", legado: false });
  });

  it("lee los enlaces anteriores con ?t= y los marca para pasarlos al fragmento", () => {
    expect(tokenDeUbicacion("", "?t=abc")).toEqual({ token: "abc", legado: true });
    expect(tokenDeUbicacion("#t=nuevo", "?t=viejo")).toEqual({ token: "nuevo", legado: false });
    expect(tokenDeUbicacion("", "")).toEqual({ token: "", legado: false });
    expect(tokenDeUbicacion("#otra=1", "")).toEqual({ token: "", legado: false });
  });
});

describe("autorización del pedido en la API", () => {
  const ref = "WS-20261230-AB12";
  const params = Promise.resolve({ ref: encodeURIComponent(ref) });
  const token = () => tokenOrdenDeConfig(ref, getConfig());
  const url = `https://walisuma.bo/api/pedidos/${ref}/`;

  it("acepta el token en la cabecera", async () => {
    const req = new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: token() } });
    await expect(autorizarOrden(req, params)).resolves.toBe(ref);
  });

  it("acepta todavía ?t= por compatibilidad", async () => {
    await expect(autorizarOrden(new Request(`${url}?t=${encodeURIComponent(token())}`), params)).resolves.toBe(ref);
  });

  it("responde 404 sin token, con uno inválido o con el de otro pedido", async () => {
    await expect(autorizarOrden(new Request(url), params)).rejects.toMatchObject({ status: 404 });
    // Mismo largo que un token real: llega a la comparación HMAC.
    const falso = "x".repeat(token().length);
    await expect(autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: falso } }), params)).rejects.toMatchObject({ status: 404 });
    await expect(autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: "" } }), params)).rejects.toMatchObject({ status: 404 });
    const ajeno = tokenOrdenDeConfig("WS-20261230-ZZ99", getConfig());
    await expect(autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: ajeno } }), params)).rejects.toMatchObject({ status: 404 });
  });

  it("una cabecera inválida no se compensa con un ?t= válido detrás", async () => {
    const req = new Request(`${url}?t=${encodeURIComponent(token())}`, { headers: { [CABECERA_TOKEN_PEDIDO]: "malo" } });
    await expect(autorizarOrden(req, params)).rejects.toMatchObject({ status: 404 });
  });
});

describe("vencimiento del token del pedido", () => {
  const ref = "WS-20261230-AB12";
  const params = Promise.resolve({ ref });
  const url = `https://walisuma.bo/api/pedidos/${ref}/`;

  it("un token vencido responde 404 con el mismo mensaje que uno falso", async () => {
    const vencido = tokenOrden(ref, getConfig().orderTokenSecret, { diasVigencia: 1, ahora: Date.now() - 2 * 86_400_000 });
    const e = await autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: vencido } }), params).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 404, message: ENLACE_NO_VALIDO });
    const falso = await autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: "malo" } }), params).catch((x: unknown) => x);
    expect(falso).toMatchObject({ status: 404, message: ENLACE_NO_VALIDO });
  });

  it("el token emitido usa ORDER_TOKEN_TTL_DAYS y el navegador puede mostrar su vencimiento", () => {
    const ahora = Date.UTC(2026, 11, 30, 12);
    const t = tokenOrdenDeConfig(ref, { orderTokenSecret: "s".repeat(40), ORDER_TOKEN_TTL_DAYS: 7 }, ahora);
    expect(vencimientoDeToken(t)?.getTime()).toBe(ahora + 7 * 86_400_000);
    expect(vencimientoDeToken("sin-formato")).toBeNull();
  });
});

describe("token del pedido mientras el anti-bot está en la página", () => {
  const RUTA = "/pago/pedido/WS-20261230-AB12/";
  function navegador(url: string) {
    const datos = new Map<string, string>();
    const location = new URL(url, "https://walisuma.test");
    const ir = (_e: unknown, _t: string, u: string) => (location.href = new URL(u, location).href);
    vi.stubGlobal("window", { location, history: { replaceState: ir } });
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => datos.get(k) ?? null, setItem: (k: string, v: string) => datos.set(k, v) });
    return location;
  }
  afterEach(() => vi.unstubAllGlobals());

  it("lo quita de la dirección completa, sobrevive a una recarga y lo repone al terminar", () => {
    const l = navegador(`${RUTA}#t=v2.abc.firma`);
    const reponer = ocultarTokenDePedido();
    expect(l.href).toBe(`https://walisuma.test${RUTA}`);
    expect(tokenGuardado()).toBe("v2.abc.firma");
    reponer();
    expect(l.href).toBe(`https://walisuma.test${RUTA}#t=v2.abc.firma`);
  });

  it("no toca la dirección de otra página si ya se navegó", () => {
    const l = navegador(`${RUTA}#t=v2.abc.firma`);
    const reponer = ocultarTokenDePedido();
    l.href = "https://walisuma.test/tienda/";
    reponer();
    expect(l.href).toBe("https://walisuma.test/tienda/");
  });

  it("guardado antes de ir a la pasarela, se recupera al volver por la dirección sin token", () => {
    const l = navegador(`${RUTA}#t=v2.abc.firma`);
    guardarToken("v2.abc.firma");
    l.href = `https://walisuma.test${RUTA}?retorno=tarjeta`;
    expect(tokenGuardado()).toBe("v2.abc.firma");
  });

  it("sin token no hace nada", () => {
    const l = navegador("/pago/");
    ocultarTokenDePedido()();
    expect(l.href).toBe("https://walisuma.test/pago/");
    expect(tokenGuardado()).toBe("");
  });
});
