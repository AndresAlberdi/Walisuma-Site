import "server-only";
import { guardarYAvisar, registrarAlerta } from "../alertas";
import { procesarEvento, type Dependencias } from "../checkout/servicio";
import { registrar } from "../http";
import type { CardPaymentProvider, PagoRecibido } from "../payments/types";
import { conLimite } from "./limite";
import { mezclar } from "./limpieza";

/**
 * Conciliación diaria de la tarjeta (`docs/PAGOS-TARJETA.md` §8, C2). Pide a la pasarela los pagos de los
 * últimos tres días y comprueba que cada uno esté en su orden. Cubre el aviso que nunca llegó y el pago de
 * un enlace que la orden ya no recuerda: el identificador del cobro dice de qué orden es. Puede repetirse.
 */
const VENTANA_MS = 72 * 3_600_000;
const SIMULTANEOS = 3;
/** Con menos tiempo que este no se empieza otro pago. */
const MARGEN_PAGO_MS = 8_000;

type PagoPropio = PagoRecibido & { transactionId: string; orderRef: string };

export interface Conciliacion {
  /** `false`: algo no respondió o no alcanzó el tiempo. Conviene reintentar. */
  bien: boolean;
  /** Pagos que quedaron anotados para que los revise una persona. */
  porRevisar: number;
  /** Pagos sin una orden donde anotarlos. Reintentar no lo arregla: quien llama debe avisar. */
  sinOrden: { proveedor: string; ref?: string; tx?: string }[];
}

const esPropio = (p: PagoRecibido): p is PagoPropio => Boolean(p.transactionId && p.orderRef);
const centavos = (monto: number) => Math.round(monto * 100);
const montoExacto = (p: PagoRecibido) => p.amountBob != null && p.requestedBob != null && centavos(p.amountBob) === centavos(p.requestedBob);

const anotados = (d: Dependencias, proveedor: CardPaymentProvider, pagos: PagoPropio[]) =>
  d.commerce.pagosAnotados(proveedor.id, pagos.map((p) => ({ ref: p.orderRef, transactionId: p.transactionId })));

async function revisarPago(d: Dependencias, proveedor: CardPaymentProvider, p: PagoPropio): Promise<"anotados" | "confirmados" | "por_revisar" | "sin_orden"> {
  const orden = await d.commerce.getOrder(p.orderRef);
  if (!orden) return "sin_orden";
  if (!montoExacto(p)) {
    // La consulta por cobro solo informa el valor de la deuda, no lo abonado: esto se ve únicamente aquí.
    // Otro pago de un cobro que ya está por revisar necesita su propia nota: hay más dinero que devolver.
    const transactionId = p.cantidad > 1 ? `${p.transactionId}:${p.cantidad}-pagos` : p.transactionId;
    const pago = { provider: proveedor.id, medio: proveedor.medio, transactionId, amountBob: p.amountBob, requestedBob: p.requestedBob, paidAt: p.paidAt };
    await guardarYAvisar({ ref: p.orderRef, proveedor: proveedor.id, tx: p.transactionId, motivo: "monto_distinto" }, () =>
      d.commerce.recordUnmatchedPayment(p.orderRef, { ...pago, reason: "monto_distinto" }),
    );
    return "por_revisar";
  }
  // Quizá el aviso la confirmó después de la lectura agrupada.
  if (orden.status === "paid" && (await anotados(d, proveedor, [p])).size) return "anotados";
  const estado = await proveedor.consultarAhora(p.transactionId);
  if (estado.status !== "paid" && !estado.inReview) throw new Error("La lista de pagos y la consulta del cobro no coinciden");
  const r = await procesarEvento(d, { transactionId: p.transactionId, orderRef: p.orderRef, status: "paid" }, proveedor);
  return r?.pago ? "confirmados" : "por_revisar";
}

/** `restante` da los milisegundos que quedan. No lanza. */
export async function conciliarTarjeta(d: Dependencias, proveedor: CardPaymentProvider, restante: () => number): Promise<Conciliacion> {
  const sinOrden: Conciliacion["sinOrden"] = [];
  const cuenta = { pagos: 0, anotados: 0, confirmados: 0, por_revisar: 0, sin_orden: 0, con_error: 0 };
  let pendientes: number | undefined;

  const anotarSinOrden = (p: PagoRecibido) => {
    cuenta.sin_orden++;
    sinOrden.push({ proveedor: proveedor.id, ref: p.orderRef, tx: p.transactionId });
  };

  const revisar = async (p: PagoPropio) => {
    try {
      const r = await revisarPago(d, proveedor, p);
      if (r === "sin_orden") anotarSinOrden(p);
      else cuenta[r]++;
    } catch (e) {
      cuenta.con_error++;
      // Solo el tipo: el mensaje de Odoo puede traer datos del cliente.
      registrar("ERROR", "La conciliación no pudo aplicar un pago con tarjeta", { ref: p.orderRef, tx: p.transactionId, error: (e as Error).name });
      registrarAlerta("pago_revisar", { ref: p.orderRef, proveedor: proveedor.id, tx: p.transactionId, motivo: "sin_registrar" });
    }
    pendientes!--;
  };

  const recorrer = async () => {
    const ahora = Date.now();
    const pagos = await proveedor.pagosRecibidos(new Date(ahora - VENTANA_MS), new Date(ahora), AbortSignal.timeout(Math.ceil(restante())));
    cuenta.pagos = pagos.length;
    for (const p of pagos) if (!esPropio(p)) anotarSinOrden(p);
    const propios = pagos.filter(esPropio);
    pendientes = propios.length;
    // Los de otro monto siempre se revisan, aunque la orden ya los tenga anotados.
    const listos = await anotados(d, proveedor, propios.filter(montoExacto));
    // En otro orden cada vez: los que siempre fallan no tapan a los demás.
    const cola = mezclar(propios.filter((p) => !(montoExacto(p) && listos.has(p.transactionId))));
    cuenta.anotados = propios.length - cola.length;
    pendientes = cola.length;
    await Promise.all(
      Array.from({ length: SIMULTANEOS }, async () => {
        for (let p; restante() >= MARGEN_PAGO_MS && (p = cola.shift()); ) await revisar(p);
      }),
    );
  };

  try {
    if (restante() < MARGEN_PAGO_MS) throw new Error("sin tiempo");
    await conLimite(recorrer(), restante());
  } catch (e) {
    // Sin `pendientes`, ni siquiera se pudo leer la lista.
    registrar("ERROR", "La conciliación de tarjeta se interrumpió", { error: (e as Error).name, ...cuenta, pendientes });
    return { bien: false, porRevisar: cuenta.por_revisar, sinOrden: mezclar(sinOrden) };
  }
  const bien = !pendientes && !cuenta.con_error;
  registrar(bien ? "INFO" : "WARNING", "Conciliación de tarjeta terminada", { ...cuenta, pendientes });
  // El correo de alerta muestra un solo pago: mezclados, no es siempre el mismo.
  return { bien, porRevisar: cuenta.por_revisar, sinOrden: mezclar(sinOrden) };
}
