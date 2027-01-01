import { describe, expect, it, vi } from "vitest";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { consultarEstado, iniciarCheckout, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";

/**
 * ManejoQRSimple informa `CONFIRMADO` con `pago: null` si falla al leer la evidencia (`pagoDe`, en su
 * `consumidores.ts`), y su tipo admite `pago.monto: null`. Ninguno de los dos debe perder un pago bueno.
 */
vi.spyOn(console, "warn").mockImplementation(() => {});

async function pedidoPagado() {
  const falso = new ManejoQrFalso();
  const commerce = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
  const d: Dependencias = {
    commerce,
    payments: new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, maxEmisionesPorHora: 10_000, fetch: falso.fetch }),
    catalogo: () => commerce.loadCatalog(),
    envios: [{ id: "la-paz", label: "Envío La Paz", priceUsd: 5 }],
    minutosQr: 30,
  };
  const { orden, qr } = await iniciarCheckout(d, {
    items: [{ productId: "6272", variantId: "6279", options: { Talla: "m" }, quantity: 1 }],
    shippingId: "la-paz",
    customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" },
    acceptTerms: true,
  });
  falso.pagar(qr.transactionId);
  const anotar = vi.spyOn(commerce, "recordUnmatchedPayment");
  return { d, falso, ref: orden.ref, tx: qr.transactionId, anotar };
}

describe("cobro CONFIRMADO sin los datos del pago", () => {
  it("si fue pasajero, el aviso confirma la orden y no deja una revisión falsa", async () => {
    const { d, falso, ref, tx, anotar } = await pedidoPagado();
    const { cuerpo, headers } = falso.aviso(tx);
    falso.sinDatosDelPago = 1;
    await procesarEvento(d, await d.payments.parseWebhook(cuerpo, headers));
    expect((await d.commerce.getOrder(ref))?.status).toBe("paid");
    expect(anotar).not.toHaveBeenCalled();
  });

  it("si persiste, queda en revisión y no se confirma ni se pierde", async () => {
    const { d, falso, ref, anotar } = await pedidoPagado();
    falso.sinDatosDelPago = 99;
    expect(await consultarEstado(d, ref)).toMatchObject({ enRevision: true, orden: { status: "pending_payment" } });
    expect(anotar).toHaveBeenCalledOnce();
    // Dos consultas: la normal y una sola repetición.
    expect(falso.sinDatosDelPago).toBe(97);
  });

  it("con el monto del pago en null, queda en revisión en lugar de fallar siempre", async () => {
    const { d, falso, ref, tx, anotar } = await pedidoPagado();
    Object.assign(falso.cobros.get(tx)!.pago!, { monto: null });
    expect(await consultarEstado(d, ref)).toMatchObject({ enRevision: true, orden: { status: "pending_payment" } });
    expect(anotar.mock.calls[0][1].amountBob).toBeUndefined();
  });

  it("si falla la segunda consulta, lanza: el aviso responde 5xx y se reintenta", async () => {
    const { d, falso, ref, tx, anotar } = await pedidoPagado();
    const evento = await d.payments.getStatus(tx);
    falso.sinDatosDelPago = 1;
    const consultar = falso.fetch;
    let consultas = 0;
    const payments = new ManejoQrProvider({
      baseUrl: URL_FALSA,
      token: TOKEN_FALSO,
      secretoAviso: SECRETO_AVISO_FALSO,
      fetch: (u, i) => {
        if (++consultas === 2) falso.falla = "red";
        return consultar(u, i);
      },
    });
    await expect(procesarEvento({ ...d, payments }, evento)).rejects.toMatchObject({ status: 503 });
    expect(anotar).not.toHaveBeenCalled();
    expect((await d.commerce.getOrder(ref))?.status).toBe("pending_payment");
  });

  it("anular no repite la consulta: no necesita los datos del pago", async () => {
    const { d, falso, tx } = await pedidoPagado();
    falso.sinDatosDelPago = 99;
    await expect(d.payments.cancel!(tx)).rejects.toMatchObject({ status: 409, codigo: "PAGADO_NO_SE_ANULA" });
    expect(falso.sinDatosDelPago).toBe(98);
  });

  it("en producción, el riel simulado sin monto no es dinero", async () => {
    const { falso, tx } = await pedidoPagado();
    Object.assign(falso.cobros.get(tx)!.pago!, { monto: null, riel: "simulado" });
    const p = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: undefined, produccion: true, fetch: falso.fetch });
    const e = await p.getStatus(tx);
    expect(e.status).toBe("pending");
    expect(e.inReview).toBeUndefined();
  });
});
