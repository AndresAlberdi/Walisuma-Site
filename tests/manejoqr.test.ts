import { timingSafeEqual } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { ErrorNegocio, consultarEstado, emitirQr, iniciarCheckout, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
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
  sufijoEmision,
} from "@/lib/payments/manejoqr";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const AHORA = Date.UTC(2026, 11, 29, 15, 0, 0);
const ID = /^cons-[0-9a-f]{64}$/;

// Los registros del adaptador van a console.warn; se silencian y se inspeccionan donde importa.
const registros = vi.spyOn(console, "warn").mockImplementation(() => {});

interface Extra {
  token?: string;
  secretoAviso?: string | undefined;
  produccion?: boolean;
  maxEmisionesPorHora?: number;
  reloj?: () => number;
}

function proveedor(falso: ManejoQrFalso, extra: Extra = {}) {
  return new ManejoQrProvider({
    baseUrl: `${URL_FALSA}/`,
    token: extra.token ?? TOKEN_FALSO,
    secretoAviso: "secretoAviso" in extra ? extra.secretoAviso : SECRETO_AVISO_FALSO,
    produccion: extra.produccion,
    maxEmisionesPorHora: extra.maxEmisionesPorHora ?? 10_000,
    fetch: (u, i) => falso.fetch(u, i),
    reloj: extra.reloj ?? (() => AHORA),
  });
}

function deps(extra: Extra = {}) {
  const falso = new ManejoQrFalso(() => AHORA);
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const d: Dependencias = {
    commerce,
    payments: proveedor(falso, extra),
    catalogo: () => commerce.loadCatalog(),
    envios: [{ id: "la-paz", label: "Envío La Paz", priceUsd: 5 }],
    minutosQr: 30,
  };
  return { d, falso };
}

const entrada = {
  items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
  shippingId: "la-paz",
  customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
  acceptTerms: true as const,
};

const solicitud = (orderRef = "WS-1-A", idempotencyKey?: string) => ({ orderRef, amountBob: 10, description: "x", expiresInMinutes: 30, idempotencyKey });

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

  it("deriva una referencia externa válida y reversible, estable por clave de emisión", () => {
    expect(referenciaExterna("WS-20261229-ABCD1234", "00ff")).toBe("WS-20261229-ABCD1234.00ff");
    expect(referenciaExterna("SO/2026/0001", "aa")).toBe("SO:2026:0001.aa");
    expect(referenciaPedido("SO:2026:0001.aa")).toBe("SO/2026/0001");
    expect(referenciaPedido("sin-sufijo")).toBeUndefined();
    expect(sufijoEmision("inicial")).toBe(sufijoEmision("inicial"));
    expect(sufijoEmision("inicial")).not.toBe(sufijoEmision("manejoqr:cons-1"));
    expect(sufijoEmision()).not.toBe(sufijoEmision());
    expect(referenciaExterna("SO/2026/0001")).toMatch(/^[A-Za-z0-9:_.-]{1,120}$/);
    expect(() => referenciaExterna("WS.1")).toThrow(RangeError);
    expect(() => referenciaExterna("x")).toThrow(RangeError);
  });

  it("solo CONFIRMADO con el monto exacto es pagado; en producción, nunca el riel simulado", () => {
    const pago = { confirmadoEn: "2026-12-29T15:00:00Z", monto: "10.00", riel: "api-baneco" };
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago })).toBe("paid");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: { ...pago, monto: "9.99" } })).toBe("pending");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: null })).toBe("pending");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: { ...pago, riel: "simulado" } })).toBe("paid");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago: { ...pago, riel: "simulado" } }, true)).toBe("pending");
    expect(estadoDelSitio({ estado: "CONFIRMADO", monto: "10.00", pago }, true)).toBe("paid");
    for (const e of ["PAGO_DETECTADO", "EN_REVISION", "QR_ACTIVO", "BORRADOR", "ESTADO_FUTURO"]) {
      expect(estadoDelSitio({ estado: e, monto: "10.00", pago: null })).toBe("pending");
    }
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
    const qr = await proveedor(falso).createQr({ orderRef: "WS-20261229-AB12CD34", amountBob: 1183.2, description: "Walisuma WS-20261229-AB12CD34", expiresInMinutes: 30, idempotencyKey: "inicial" });
    const p = falso.pedidos[0];
    expect(p.ruta).toBe("/api/v1/cobros");
    expect(p.autorizacion).toBe(`Bearer ${TOKEN_FALSO}`);
    expect(p.cuerpo).toEqual({
      referenciaExterna: `WS-20261229-AB12CD34.${sufijoEmision("inicial")}`,
      concepto: "Walisuma WS-20261229-AB12CD34",
      monto: "1183.20",
      horasDeVigencia: 1,
    });
    expect(qr.transactionId).toMatch(ID);
    expect(qr.qrImage).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(qr.expiresAt).toBe(new Date(AHORA + 3_600_000).toISOString());
    expect(await proveedor(falso).getStatus(qr.transactionId)).toEqual({ transactionId: qr.transactionId, orderRef: "WS-20261229-AB12CD34", status: "pending" });
  });

  it("dos emisiones simultáneas con la misma clave dan un solo QR", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const [a, b] = await Promise.all([p.createQr(solicitud("WS-1-A", "inicial")), p.createQr(solicitud("WS-1-A", "inicial"))]);
    expect(a.transactionId).toBe(b.transactionId);
    expect(falso.cobros.size).toBe(1);
  });

  it("si la referencia del intento ya terminó sin pago, emite con otra; si tiene pago, no emite", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const a = await p.createQr(solicitud("WS-1-A", "k"));
    await p.cancel(a.transactionId);
    const b = await p.createQr(solicitud("WS-1-A", "k"));
    expect(b.transactionId).not.toBe(a.transactionId);
    expect(falso.cobros.get(b.transactionId)?.estado).toBe("QR_ACTIVO");

    const c = await p.createQr(solicitud("WS-2-B", "k"));
    falso.pagar(c.transactionId);
    await expect(p.createQr(solicitud("WS-2-B", "k"))).rejects.toMatchObject({ status: 409, codigo: "CONFIRMADO" });
    expect([...falso.cobros.values()].filter((x) => x.referenciaExterna.startsWith("WS-2-B"))).toHaveLength(1);
  });

  it("pide la imagen aparte si la creación no la trae", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    falso.conImagen = false;
    const qr = await proveedor(falso).createQr(solicitud());
    expect(qr.qrImage).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(falso.pedidos.map((x) => `${x.metodo} ${x.ruta}`)).toEqual(["POST /api/v1/cobros", `GET /api/v1/cobros/${qr.transactionId}/qr`]);
  });

  it("anula el QR emitido si el sitio no lo puede usar", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const otroMonto = vi.fn<typeof fetch>(async (u, i) => {
      const r = await falso.fetch(u, i);
      if (i?.method !== "POST" || !String(u).endsWith("/cobros")) return r;
      const d = (await r.json()) as { cobro: { monto: string } };
      d.cobro.monto = "11.00";
      return Response.json(d, { status: r.status });
    });
    const p = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, maxEmisionesPorHora: 10_000, reloj: () => AHORA, fetch: otroMonto });
    await expect(p.createQr(solicitud())).rejects.toMatchObject({ status: 502, codigo: "RESPUESTA_NO_RECONOCIDA" });
    expect([...falso.cobros.values()][0].estado).toBe("ANULADO");
  });

  it("informa el pago con el monto cobrado y la hora del banco", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const qr = await p.createQr({ ...solicitud(), amountBob: 50, expiresInMinutes: 90 });
    expect((falso.pedidos[0].cuerpo as { horasDeVigencia: number }).horasDeVigencia).toBe(2);
    falso.pagar(qr.transactionId);
    expect(await p.getStatus(qr.transactionId)).toEqual({
      transactionId: qr.transactionId,
      orderRef: "WS-1-A",
      status: "paid",
      paidAt: new Date(AHORA).toISOString(),
      amountBob: 50,
      requestedBob: 50,
    });
  });

  it("no da por pagado un cobro confirmado por menos ni, en producción, uno simulado", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const qr = await proveedor(falso).createQr(solicitud("WS-1-A", "uno"));
    falso.pagar(qr.transactionId, "9.00", "revision-manual");
    registros.mockClear();
    expect((await proveedor(falso).getStatus(qr.transactionId)).status).toBe("pending");
    expect(registros).toHaveBeenCalledWith(expect.stringContaining("monto distinto"));

    const sim = await proveedor(falso).createQr(solicitud("WS-1-A", "dos"));
    falso.pagar(sim.transactionId, undefined, "automatico", "simulado");
    expect((await proveedor(falso).getStatus(sim.transactionId)).status).toBe("paid");
    registros.mockClear();
    expect((await proveedor(falso, { produccion: true }).getStatus(sim.transactionId)).status).toBe("pending");
    expect(registros).toHaveBeenCalledWith(expect.stringMatching(/"ERROR".*riel simulado/));
  });

  it("traduce los errores a mensajes para el cliente sin exponer el token ni el servicio", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const e401 = await proveedor(falso, { token: "otro".repeat(10) }).createQr(solicitud()).catch((x: unknown) => x);
    expect(e401).toBeInstanceOf(ErrorNegocio);
    expect(e401).toMatchObject({ status: 503, codigo: "NO_AUTORIZADO" });
    falso.falla = { status: 429, codigo: "CUPO_POR_HORA_AGOTADO" };
    await expect(proveedor(falso).createQr(solicitud())).rejects.toMatchObject({ status: 503, codigo: "CUPO_POR_HORA_AGOTADO" });
    falso.falla = { status: 502, codigo: "PROVEEDOR_RECHAZO" };
    await expect(proveedor(falso).createQr(solicitud())).rejects.toMatchObject({ status: 503, codigo: "PROVEEDOR_RECHAZO" });
    falso.falla = "red";
    const e = (await proveedor(falso).createQr(solicitud()).catch((x: unknown) => x)) as Error;
    expect(e).toMatchObject({ status: 503, codigo: "SIN_RESPUESTA" });
    for (const m of [e.message, (e401 as Error).message, ...registros.mock.calls.map((c) => String(c[0]))]) {
      expect(m).not.toContain(TOKEN_FALSO);
      expect(m).not.toContain("otro".repeat(10));
      expect(m).not.toContain(URL_FALSA);
    }
    const espia = vi.fn<typeof fetch>(async () => Response.json({}, { status: 500 }));
    await new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, fetch: espia }).getStatus("cons-1").catch(() => {});
    expect(espia.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it("aplica un tope local de emisiones por hora antes de llamar al servicio", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const reloj = () => AHORA + 50 * 3_600_000; // ventana propia de esta prueba
    const p = proveedor(falso, { maxEmisionesPorHora: 2, reloj });
    await p.createQr(solicitud("WS-1-A"));
    await p.createQr(solicitud("WS-2-B"));
    await expect(p.createQr(solicitud("WS-3-C"))).rejects.toMatchObject({ status: 503, codigo: "TOPE_LOCAL" });
    expect(falso.pedidos).toHaveLength(2);
  });

  it("rechaza respuestas que no cumplen el contrato o identificadores peligrosos", async () => {
    const raro = vi.fn<typeof fetch>(async () => Response.json({ cobro: { id: "cons-1", estado: "QR_ACTIVO", monto: 10 } }, { status: 201 }));
    const p = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, maxEmisionesPorHora: 10_000, reloj: () => AHORA, fetch: raro });
    await expect(p.createQr(solicitud())).rejects.toMatchObject({ status: 502 });
    await expect(p.getStatus("../dueño")).rejects.toThrow();
    expect(raro).toHaveBeenCalledTimes(1);
  });

  it("anula un cobro pendiente, no toca uno terminado y se niega a anular uno pagado o en revisión", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const a = await p.createQr(solicitud("WS-1-A"));
    await p.cancel(a.transactionId);
    expect((await p.getStatus(a.transactionId)).status).toBe("failed");

    const r = await p.createQr(solicitud("WS-2-B"));
    falso.cobros.get(r.transactionId)!.estado = "RECHAZADO";
    const antes = falso.pedidos.length;
    await p.cancel(r.transactionId);
    expect(falso.pedidos.slice(antes).map((x) => x.metodo)).toEqual(["GET"]);

    const b = await p.createQr(solicitud("WS-3-C"));
    falso.pagar(b.transactionId);
    await expect(p.cancel(b.transactionId)).rejects.toMatchObject({ status: 409, codigo: "PAGADO_NO_SE_ANULA", message: "La orden ya fue pagada" });

    const c = await p.createQr(solicitud("WS-4-D"));
    falso.cobros.get(c.transactionId)!.estado = "PAGO_DETECTADO";
    await expect(p.cancel(c.transactionId)).rejects.toMatchObject({ status: 409, codigo: "TRANSICION_PAGO_DETECTADO_A_ANULADO" });
  });

  it("pide verificar otra vez con el banco un cobro vencido antes de darlo por cerrado", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const vencer = async (ref: string) => {
      const { transactionId } = await p.createQr(solicitud(ref));
      falso.cobros.get(transactionId)!.estado = "VENCIDO";
      return transactionId;
    };

    const sinPago = await vencer("WS-1-A");
    await p.cancel(sinPago);
    expect(falso.cobros.get(sinPago)?.estado).toBe("ANULADO");
    // Repetirlo no vuelve a llamar al banco.
    const antes = falso.pedidos.length;
    await p.cancel(sinPago);
    expect(falso.pedidos.slice(antes).map((x) => x.metodo)).toEqual(["GET"]);

    const pagado = await vencer("WS-2-B");
    falso.pagosTardios.add(pagado);
    await expect(p.cancel(pagado)).rejects.toMatchObject({ status: 409, codigo: "PAGO_TARDIO_EN_REVISION" });

    const sinBanco = await vencer("WS-3-C");
    falso.anulacionFalla.set(sinBanco, { status: 503, codigo: "SERVICIO_NO_DISPONIBLE" });
    await expect(p.cancel(sinBanco)).rejects.toMatchObject({ status: 503, codigo: "SERVICIO_NO_DISPONIBLE" });
    expect(falso.cobros.get(sinBanco)?.estado).toBe("VENCIDO");
  });

  it("un cobro en revisión es dinero por revisar, nunca un pago", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const { transactionId } = await p.createQr(solicitud());
    falso.cobros.get(transactionId)!.estado = "EN_REVISION";
    const e = await p.getStatus(transactionId);
    expect(e).toMatchObject({ status: "pending", inReview: true, requestedBob: 10 });
    expect(e.amountBob).toBeUndefined();
    // `PAGO_DETECTADO` aún se concilia solo: no hay nada que revisar.
    falso.cobros.get(transactionId)!.estado = "PAGO_DETECTADO";
    expect((await p.getStatus(transactionId)).inReview).toBeUndefined();
  });

  it("verifica el aviso firmado y rechaza el que no lo está", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const qr = await p.createQr(solicitud());
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    expect(await p.parseWebhook(cuerpo, headers)).toMatchObject({ transactionId: qr.transactionId, orderRef: "WS-1-A", status: "paid", amountBob: 10 });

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
  it("cobra el pedido y lo confirma tras el aviso; el aviso repetido no cambia nada", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    expect(qr.simulated).toBe(false);
    expect(qr.image).toMatch(/^data:image\/png;base64,/);
    expect(falso.cobros.get(qr.transactionId)?.monto).toBe("1183.20");
    expect((await consultarEstado(d, orden.ref)).orden.status).toBe("pending_payment");

    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    const ev = await d.payments.parseWebhook(cuerpo, headers);
    const antes = falso.pedidos.length;
    const r = await procesarEvento(d, ev);
    expect(r?.orden.status).toBe("paid");
    // Lo que confirmó fue una consulta GET posterior al aviso.
    expect(falso.pedidos.slice(antes).map((p) => `${p.metodo} ${p.ruta}`)).toEqual([`GET /api/v1/cobros/${qr.transactionId}`]);
    expect((await d.commerce.getOrder(orden.ref))?.status).toBe("paid");
    const repetido = await procesarEvento(d, ev);
    expect(repetido?.orden.status).toBe("paid");
  });

  it("un aviso bien firmado que contradice el estado del servicio no confirma", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    // Aviso firmado con el secreto correcto, pero el cobro sigue QR_ACTIVO en el servicio.
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    const c = falso.cobros.get(qr.transactionId)!;
    c.estado = "QR_ACTIVO";
    c.pago = null;
    const r = await procesarEvento(d, await d.payments.parseWebhook(cuerpo, headers));
    expect(r?.orden.status).toBe("pending_payment");
    expect((await d.commerce.getOrder(orden.ref))?.status).toBe("pending_payment");
  });

  it("un aviso válido de una transacción anterior no confirma el pedido", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    falso.cobros.get(qr.transactionId)!.estado = "VENCIDO";
    const nuevo = await emitirQr(d, (await d.commerce.getOrder(orden.ref))!);
    expect(nuevo.transactionId).not.toBe(qr.transactionId);
    expect(falso.cobros.get(qr.transactionId)?.estado).toBe("ANULADO");
    // Aunque el anterior figurase pagado, el aviso no corresponde a la transacción vigente.
    falso.pagar(qr.transactionId);
    const { cuerpo, headers } = falso.aviso(qr.transactionId);
    expect(await procesarEvento(d, await d.payments.parseWebhook(cuerpo, headers))).toBeNull();
    expect((await consultarEstado(d, orden.ref)).orden.status).toBe("pending_payment");
  });

  it("no emite otro QR si el anterior no se pudo anular", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    falso.cobros.get(qr.transactionId)!.estado = "VENCIDO";
    falso.anulacionFalla.set(qr.transactionId, { status: 409, codigo: "PAGO_TARDIO_EN_REVISION" });
    const emisiones = () => falso.pedidos.filter((p) => p.metodo === "POST" && p.ruta === "/api/v1/cobros").length;
    expect(emisiones()).toBe(1);
    await expect(emitirQr(d, (await d.commerce.getOrder(orden.ref))!)).rejects.toMatchObject({ status: 409 });
    expect(emisiones()).toBe(1);
    expect(falso.cobros.size).toBe(1);
  });

  it("con el QR vencido y sin pago, da uno nuevo tras verificar el anterior", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    falso.cobros.get(qr.transactionId)!.estado = "VENCIDO";
    const nuevo = await emitirQr(d, (await d.commerce.getOrder(orden.ref))!);
    expect(nuevo.transactionId).not.toBe(qr.transactionId);
    expect(falso.cobros.get(qr.transactionId)?.estado).toBe("ANULADO");
  });

  it("con el QR vencido pero pagado tarde no emite otro; el pago se anota y avisa una vez, y una persona puede aceptarlo", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    falso.cobros.get(qr.transactionId)!.estado = "VENCIDO";
    falso.pagosTardios.add(qr.transactionId);
    const anotar = vi.spyOn(d.commerce, "recordUnmatchedPayment");
    registros.mockClear();
    const alertas = () => registros.mock.calls.map(([x]) => JSON.parse(String(x)) as Record<string, unknown>).filter((x) => x.alerta === "pago_revisar");

    await expect(emitirQr(d, (await d.commerce.getOrder(orden.ref))!)).rejects.toMatchObject({ status: 409 });
    expect(falso.cobros.size).toBe(1);

    for (let i = 0; i < 2; i++) {
      const e = await consultarEstado(d, orden.ref);
      expect(e).toMatchObject({ enRevision: true, orden: { status: "pending_payment" } });
    }
    expect(anotar).toHaveBeenCalledWith(orden.ref, expect.objectContaining({ transactionId: qr.transactionId }));
    expect(alertas()).toHaveLength(1);
    await expect(emitirQr(d, (await d.commerce.getOrder(orden.ref))!)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("No vuelva a pagar") });
    expect(falso.cobros.size).toBe(1);

    falso.pagar(qr.transactionId);
    expect((await consultarEstado(d, orden.ref)).orden.status).toBe("paid");
  });

  it("regenera tras un cobro rechazado sin intentar anularlo", async () => {
    const { d, falso } = deps();
    const { orden, qr } = await iniciarCheckout(d, entrada);
    falso.cobros.get(qr.transactionId)!.estado = "RECHAZADO";
    const nuevo = await emitirQr(d, (await d.commerce.getOrder(orden.ref))!);
    expect(nuevo.transactionId).not.toBe(qr.transactionId);
    expect(falso.pedidos.some((p) => p.ruta.endsWith("/anular"))).toBe(false);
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
    // En producción la tasa debe venir de Odoo (la fija está prohibida): se completa con datos ficticios.
    const odoo = { COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://odoo.ejemplo.bo", ODOO_DB: "ficticia", ODOO_API_KEY: secreto };
    const c = construirConfig({ ...completo, ...odoo, APP_ENV: "production", TURNSTILE_DISABLED_IN_PRODUCTION: "true", MANEJOQR_API_URL: "https://mqs.ejemplo.bo" });
    expect(c.PAYMENT_PROVIDER).toBe("manejoqr");
    expect(c.MANEJOQR_TIMEOUT_MS).toBe(10000);
    expect(c.MANEJOQR_MAX_QR_POR_HORA).toBe(40);
  });
});

describe("reintentos deterministas de la emisión", () => {
  it("con la referencia terminada, dos emisiones simultáneas siguen dando un solo QR", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const a = await p.createQr(solicitud("WS-1-A", "k"));
    await p.cancel(a.transactionId);
    const [b, c] = await Promise.all([p.createQr(solicitud("WS-1-A", "k")), p.createQr(solicitud("WS-1-A", "k"))]);
    expect(b.transactionId).toBe(c.transactionId);
    expect([...falso.cobros.values()].filter((x) => x.estado === "QR_ACTIVO")).toHaveLength(1);
  });

  it("no hace un tercer intento si la segunda referencia también terminó", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    const a = await p.createQr(solicitud("WS-1-A", "k"));
    await p.cancel(a.transactionId);
    const b = await p.createQr(solicitud("WS-1-A", "k"));
    await p.cancel(b.transactionId);
    await expect(p.createQr(solicitud("WS-1-A", "k"))).rejects.toMatchObject({ status: 503, codigo: "REFERENCIA_TERMINADA" });
    expect(falso.cobros.size).toBe(2);
  });

  it("si la referencia del intento se usó con otro monto, emite con una propia del monto", async () => {
    const falso = new ManejoQrFalso(() => AHORA);
    const p = proveedor(falso);
    await p.createQr(solicitud("WS-1-A", "k"));
    const otro = await p.createQr({ ...solicitud("WS-1-A", "k"), amountBob: 11 });
    expect(falso.cobros.get(otro.transactionId)?.monto).toBe("11.00");
    const [x, y] = await Promise.all([p.createQr({ ...solicitud("WS-1-A", "k"), amountBob: 11 }), p.createQr({ ...solicitud("WS-1-A", "k"), amountBob: 11 })]);
    expect(x.transactionId).toBe(otro.transactionId);
    expect(y.transactionId).toBe(otro.transactionId);
  });
});
