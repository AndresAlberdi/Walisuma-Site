import { describe, expect, it } from "vitest";
import { getConfig } from "@/lib/config";
import { CABECERA_TOKEN_PEDIDO, rutaPedido, tokenDeUbicacion } from "@/lib/pedido-token";
import { autorizarOrden } from "@/lib/pedidos-api";
import { tokenOrden } from "@/lib/security/token";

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
  const token = () => tokenOrden(ref, getConfig().orderTokenSecret);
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
    const ajeno = tokenOrden("WS-20261230-ZZ99", getConfig().orderTokenSecret);
    await expect(autorizarOrden(new Request(url, { headers: { [CABECERA_TOKEN_PEDIDO]: ajeno } }), params)).rejects.toMatchObject({ status: 404 });
  });

  it("una cabecera inválida no se compensa con un ?t= válido detrás", async () => {
    const req = new Request(`${url}?t=${encodeURIComponent(token())}`, { headers: { [CABECERA_TOKEN_PEDIDO]: "malo" } });
    await expect(autorizarOrden(req, params)).rejects.toMatchObject({ status: 404 });
  });
});
