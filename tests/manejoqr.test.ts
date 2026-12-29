import { timingSafeEqual } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { consultarEstado, emitirQr, iniciarCheckout, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import {
  CABECERA_FIRMA_MQS,
  ManejoQrProvider,
  avisoValido,
  centavosDesdeDecimal,
  decimalDesdeBob,
  estadoDelSitio,
  firmarAviso,
  referenciaExterna,
  referenciaPedido,
} from "@/lib/payments/manejoqr";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const AHORA = Date.UTC(2026, 11, 29, 15, 0, 0);

function proveedor(falso: ManejoQrFalso, extra: { token?: string; secretoAviso?: string | undefined } = {}) {
  return new ManejoQrProvider({
    baseUrl: `${URL_FALSA}/`,
    token: extra.token ?? TOKEN_FALSO,
    secretoAviso: "secretoAviso" in extra ? extra.secretoAviso : SECRETO_AVISO_FALSO,
    fetch: falso.fetch,
    reloj: () => AHORA,
  });
}

function deps(falso = new ManejoQrFalso(() => AHORA)) {
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const payments = proveedor(falso);
  const d: Dependencias = {
    commerce,
    payments,
    catalogo: () => commerce.loadCatalog(),
    envios: [{ id: "la-paz", label: "Envío La Paz", priceUsd: 5 }],
    minutosQr: 30,
  };
  return { d, falso, payments, commerce };
}

const entrada = {
  items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
  shippingId: "la-paz",
  customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
  acceptTerms: true as const,
};

describe("montos y referencias", () => {
  it("convierte montos sin pasar por punto flotante", () => {
    expect(centavosDesdeDecimal("150.50")).toBe(15050);
    expect(centavosDesdeDecimal("150.5")).toBe(15050);
    expect(centavosDesdeDecimal("7")).toBe(700);
    expect(() => centavosDesdeDecimal("1,50")).toThrow(RangeError);
    expect(() => centavosDesdeDecimal("1.505")).toThrow(RangeError);
    expect(decimalDesdeBob(1183.2)).toBe("1183.20");
    expect(decimalDesdeBob(0.07)).toBe("0.07");
    expect(decimalDesdeBob(139.33)).toBe("139.33");
    expect(() => decimalDesdeBob(0)).toThrow(RangeError);
    expect(() => decimalDesdeBob(Number.NaN)).toThrow(RangeError);
  });

  it("deriva una referencia externa única por emisión y recupera la del pedido", () => {
    expect(referenciaExterna("WS-20261229-ABCD1234", "00ff")).toBe("WS-20261229-ABCD1234.00ff");
    expect(referenciaExterna("SO/2026/0001", "aa")).toBe("SO:2026:0001.aa");
    expect(referenciaPedido("SO:2026:0001.aa")).toBe("SO/2026/0001");
    expect(referenciaPedido("sin-sufijo")).toBeUndefined();
    expect(referenciaExterna("WS-1")).not.toBe(referenciaExterna("WS-1"));
    expect(() => referenciaExterna("WS.1")).toThrow(RangeError);
    expect(() => referenciaExterna("x")).toThrow(RangeError);
  });

  it("solo CONFIRMADO con el monto exacto es pagado", () => {
    const pago = { confirmadoEn: "2026-12-29T15:00:00Z", monto: "10.00" };
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago })).toBe("paid");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: { ...pago, monto: "9.99" } })).toBe("pending");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: null })).toBe("pending");
    expect(estadoDelSitio({ estado: "PAGO_DETECTADO", monto: "10.00", pago: null })).toBe("pending");
    expect(estadoDelSitio({ estado: "EN_REVISION", monto: "10.00", pago: null })).toBe("pending");
    expect(estadoDelSitio({ estado: "QR_ACTIVO", monto: "10.00", pago: null })).toBe("pending");
    expect(estadoDelSitio({ estado: "VENCIDO", monto: "10.00", pago: null })).toBe("expired");
    expect(estadoDelSitio({ estado: "ANULADO", monto: "10.00", pago: null })).toBe("failed");
    expect(estadoDelSitio({ estado: "RECHAZADO", monto: "10.00", pago: null })).toBe("failed");
  });
});

describe("firma del aviso", () => {
  const cuerpo = '{"evento":"cobro.confirmado"}';
  const t = Math.floor(AHORA / 1000);

  it("acepta la firma correcta y rechaza cuerpo, secreto o marca de tiempo alterados", () => {
    const firma = firmarAviso(cuerpo, SECRETO_AVISO_FALSO, t);
    expect(avisoValido(cuerpo, firma, SECRETO_AVISO_FALSO, AHORA)).toBe(true);
    expect(avisoValido(`${cuerpo} `, firma, SECRETO_AVISO_FALSO, AHORA)).toBe(false);
    expect(avisoValido(cuerpo, firmarAviso(cuerpo, "b".repeat(40), t), SECRETO_AVISO_FALSO, AHORA)).toBe(false);
    expect(avisoValido(cuerpo, firma, SECRETO_AVISO_FALSO, AHORA + 301_000)).toBe(false);
    expect(avisoValido(cuerpo, firma, SECRETO_AVISO_FALSO, AHORA + 299_000)).toBe(true);
    // La marca de tiempo es parte de lo firmado: cambiarla invalida la firma.
    expect(avisoValido(cuerpo, firma.replace(`t=${t}`, `t=${t + 1}`), SECRETO_AVISO_FALSO, AHORA)).toBe(false);
  });

  it("no lanza ante cabeceras mal formadas", () => {
    for (const c of [null, "", "basura", "t=,v1=", "t=abc,v1=00", `t=${t}`, `t=${t},v1=corta`, `t=${t},v1=${"z".repeat(600)}`]) {
      expect(avisoValido(cuerpo, c, SECRETO_AVISO_FALSO, AHORA)).toBe(false);
    }
  });

  it("compara en tiempo constante", () => {
    vi.mocked(timingSafeEqual).mockClear();
    avisoValido(cuerpo, firmarAviso(cuerpo, SECRETO_AVISO_FALSO, t), SECRETO_AVISO_FALSO, AHORA);
    expect(timingSafeEqual).toHaveBeenCalledTimes(1);
  });
});

describe("proveedor ManejoQRSimple contra el servicio simulado", () => {
  it("emite el cobro con token, monto en texto y vigencia en horas", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const qr = await proveedor(falso).createQr({ orderRef: "WS-20261229-AB12CD34", amountBob: 1183.2, description: "Walisuma WS-20261229-AB12CD34", expiresInMinutes: 30 });
    const p = falso.pedidos[0];
    expect(p.ruta).toBe("/api/v1/cobros");
    expect(p.autorizacion).toBe(`Bearer ${TOKEN_FALSO}`);
    expect(p.cuerpo).toMatchObject({ monto: "1183.20", horasDeVigencia: 1, concepto: "Walisuma WS-20261229-AB12CD34" });
    expect((p.cuerpo as { referenciaExterna: string }).referenciaExterna).toMatch(/^WS-20261229-AB12CD34\.[0-9a-f]{8}$/);
    expect(qr.transactionId).toBe("cons-1");
    expect(qr.qrImage).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(qr.expiresAt).toBe(new Date(AHORA + 3_600_000).toISOString());
    expect(await proveedor(falso).getStatus("cons-1")).toEqual({ transactionId: "cons-1", orderRef: "WS-20261229-AB12CD34", status: "pending" });
  });

  it("informa el pago con el monto cobrado y la hora del banco", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const qr = await p.createQr({ orderRef: "WS-1-A", amountBob: 50, description: "x", expiresInMinutes: 90 });
    expect((falso.pedidos[0].cuerpo as { horasDeVigencia: number }).horasDeVigencia).toBe(2);
    falso.pagar(qr.transactionId);
    expect(await p.getStatus(qr.transactionId)).toEqual({
      transactionId: "cons-1",
      orderRef: "WS-1-A",
      status: "paid",
      paidAt: new Date(AHORA).toISOString(),
      amountBob: 50,
    });
  });

  it("no da por pagado un cobro confirmado por menos y lo registra para revisión", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const qr = await p.createQr({ orderRef: "WS-1-A", amountBob: 50, description: "x", expiresInMinutes: 30 });
    falso.pagar(qr.transactionId, "49.00", "revision-manual");
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await p.getStatus(qr.transactionId)).status).toBe("pending");
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("monto distinto"));
    aviso.mockRestore();
  });

  it("traduce errores sin exponer el token y no sigue redirecciones", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const s = { orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 };
    await expect(proveedor(falso, { token: "otro".repeat(10) }).createQr(s)).rejects.toMatchObject({ status: 401, codigo: "NO_AUTORIZADO" });
    falso.falla = { status: 502, codigo: "PROVEEDOR_RECHAZO" };
    await expect(proveedor(falso).createQr(s)).rejects.toMatchObject({ status: 502, codigo: "PROVEEDOR_RECHAZO" });
    falso.falla = "red";
    const e = (await proveedor(falso).createQr(s).catch((x: unknown) => x)) as Error;
    expect(e).toMatchObject({ status: 503 });
    expect(String(e.message)).not.toContain(TOKEN_FALSO);
    const espia = vi.fn<typeof fetch>(async () => Response.json({}, { status: 500 }));
    await new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, fetch: espia }).getStatus("cons-1").catch(() => {});
    expect(espia.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it("rechaza respuestas que no cumplen el contrato o identificadores peligrosos", async () => {
    const raro = vi.fn<typeof fetch>(async () => Response.json({ cobro: { id: "cons-1", estado: "QR_ACTIVO", monto: 10 } }, { status: 201 }));
    const p = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, fetch: raro });
    await expect(p.createQr({ orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 })).rejects.toMatchObject({ status: 502 });
    await expect(p.getStatus("../dueño")).rejects.toThrow();
    expect(raro).toHaveBeenCalledTimes(1);
  });

  it("anula un cobro pendiente y se niega a anular uno pagado", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const a = await p.createQr({ orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 });
    await p.cancel(a.transactionId);
    expect((await p.getStatus(a.transactionId)).status).toBe("failed");
    const b = await p.createQr({ orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 });
    falso.pagar(b.transactionId);
    await expect(p.cancel(b.transactionId)).rejects.toMatchObject({ status: 409, codigo: "PAGADO_NO_SE_ANULA" });
  });

  it("verifica el aviso firmado y rechaza el que no lo está", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const qr = await p.createQr({ orderRef: "WS-1-A", amountBob: 10, description: "x", expiresInMinutes: 30 });
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    expect(await p.parseWebhook(cuerpo, headers)).toMatchObject({ transactionId: "cons-1", orderRef: "WS-1-A", status: "paid", amountBob: 10 });

    const otro = falso.aviso(qr.transactionId, "b".repeat(40));
    await expect(p.parseWebhook(otro.cuerpo, otro.headers)).rejects.toThrow("Firma inválida");
    const viejo = falso.aviso(qr.transactionId, SECRETO_AVISO_FALSO, Math.floor(AHORA / 1000) - 600);
    await expect(p.parseWebhook(viejo.cuerpo, viejo.headers)).rejects.toThrow("Firma inválida");
    await expect(p.parseWebhook(cuerpo, new Headers())).rejects.toThrow("Firma inválida");
    await expect(proveedor(falso, { secretoAviso: undefined }).parseWebhook(cuerpo, headers)).rejects.toThrow(/no configurado/);

    const ajeno = JSON.stringify({ evento: "cobro.anulado", idEvento: "x" });
    const h = new Headers({ [CABECERA_FIRMA_MQS]: firmarAviso(ajeno, SECRETO_AVISO_FALSO, Math.floor(AHORA / 1000)) });
    await expect(p.parseWebhook(ajeno, h)).rejects.toThrow("Notificación no reconocida");
    const roto = "{no-json";
    const h2 = new Headers({ [CABECERA_FIRMA_MQS]: firmarAviso(roto, SECRETO_AVISO_FALSO, Math.floor(AHORA / 1000)) });
    await expect(p.parseWebhook(roto, h2)).rejects.toThrow("Notificación no reconocida");
  });
});

describe("flujo de compra con ManejoQRSimple", () => {
  it("cobra el pedido, confirma solo tras consultar el estado y es idempotente", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    expect(qr.simulated).toBe(false);
    expect(qr.image).toMatch(/^data:image\/png;base64,/);
    expect(falso.cobros.get(qr.transactionId)?.monto).toBe("1183.20");

    expect((await consultarEstado(d, orden.ref)).orden.status).toBe("pending_payment");
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    const ev = await d.payments.parseWebhook(cuerpo, headers);
    const r = await procesarEvento(d, ev);
    expect(r?.orden.status).not.toBe("pending_payment");
    // El aviso repetido no cambia nada.
    expect((await procesarEvento(d, ev))?.orden.status ?? "sin-cambio").not.toBe("pending_payment");
    // Lo que confirmó fue la consulta GET, no el aviso.
    expect(falso.pedidos.some((p) => p.metodo === "GET" && p.ruta === `/api/v1/cobros/${qr.transactionId}`)).toBe(true);
  });

  it("un aviso válido de una transacción anterior no confirma el pedido", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    const nuevo = await emitirQr(d, (await d.commerce.getOrder(orden.ref))!);
    expect(falso.cobros.get(qr.transactionId)?.estado).toBe("ANULADO");
    // Aunque el anterior figurase pagado, el aviso no corresponde a la transacción vigente.
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    expect(await procesarEvento(d, await d.payments.parseWebhook(cuerpo, headers))).toBeNull();
    expect((await consultarEstado(d, orden.ref)).orden.status).toBe("pending_payment");
    expect(nuevo.transactionId).not.toBe(qr.transactionId);
  });

  it("no emite otro QR si el anterior no se pudo anular", async () => {
    const { d, falso } = deps();
    const { orden } = await iniciarCheckout(d, entrada);
    falso.falla = null;
    const antes = falso.cobros.size;
    const original = falso.fetch;
    let llamadas = 0;
    Object.assign(falso, {
      fetch: async (u: RequestInfo | URL, i?: RequestInit) => {
        llamadas++;
        if (String(u).endsWith("/anular")) return Response.json({ error: { codigo: "PAGO_TARDIO_EN_REVISION" } }, { status: 409 });
        return original(u, i);
      },
    });
    const p = proveedor(falso);
    await expect(emitirQr({ ...d, payments: p }, (await d.commerce.getOrder(orden.ref))!)).rejects.toMatchObject({ status: 409 });
    expect(falso.cobros.size).toBe(antes);
    expect(llamadas).toBe(2);
  });
});

describe("configuración del proveedor", () => {
  const secreto = "x".repeat(40);
  const base = { APP_ENV: "staging", ORDER_TOKEN_SECRET: secreto, PAYMENT_PROVIDER: "manejoqr" };

  it("exige URL, token y secreto del aviso", () => {
    expect(() => construirConfig(base)).toThrow(/MANEJOQR_API_URL.*MANEJOQR_API_TOKEN.*PAYMENT_WEBHOOK_SECRET/);
    expect(() => construirConfig({ ...base, MANEJOQR_API_URL: "https://mqs.ejemplo.bo", MANEJOQR_API_TOKEN: "corto", PAYMENT_WEBHOOK_SECRET: secreto })).toThrow(/MANEJOQR_API_TOKEN/);
  });

  it("exige https fuera de local y se admite en producción", () => {
    const completo = { ...base, MANEJOQR_API_TOKEN: secreto, PAYMENT_WEBHOOK_SECRET: secreto };
    expect(() => construirConfig({ ...completo, MANEJOQR_API_URL: "http://mqs.ejemplo.bo" })).toThrow(/https/);
    expect(construirConfig({ ...completo, APP_ENV: "local", MANEJOQR_API_URL: "http://localhost:8080" }).PAYMENT_PROVIDER).toBe("manejoqr");
    const c = construirConfig({ ...completo, APP_ENV: "production", MANEJOQR_API_URL: "https://mqs.ejemplo.bo" });
    expect(c.PAYMENT_PROVIDER).toBe("manejoqr");
    expect(c.MANEJOQR_TIMEOUT_MS).toBe(10000);
  });
});
