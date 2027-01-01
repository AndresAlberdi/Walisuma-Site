import "server-only";
import { guardarYAvisar, registrarAlerta } from "../alertas";
import { procesarEvento, type Dependencias } from "../checkout/servicio";
import type { MotivoRevision } from "../commerce/types";
import { registrar } from "../http";
import type { Abono, CardPaymentProvider, PagoRecibido } from "../payments/types";
import { conLimite } from "./limite";
import { mezclar } from "./limpieza";

/**
 * Conciliación diaria de la tarjeta (`docs/PAGOS-TARJETA.md` §5.2). Pide a la pasarela los pagos de los
 * últimos 30 días y comprueba que cada uno esté en su orden. Cubre el aviso que nunca llegó, el pago de un
 * enlace que la orden ya no recuerda (el identificador del cobro dice de qué orden es) y el que Odoo no
 * dejó aplicar. Puede repetirse: cada pago se anota y se avisa una vez.
 */
const DIA_MS = 86_400_000;
const VENTANA_MS = 30 * DIA_MS;
/** Un pago sin orden no se puede anotar: se avisa a diario mientras sea reciente y después, una vez por semana. */
const RECIENTE_MS = 3 * DIA_MS;
const SIMULTANEOS = 3;
/** Con menos tiempo que este no se empieza otro pago. */
const MARGEN_PAGO_MS = 8_000;

type PagoPropio = PagoRecibido & { transactionId: string; orderRef: string };

export interface Conciliacion {
  /** `false`: algo no respondió o no alcanzó el tiempo. Conviene reintentar. */
  bien: boolean;
  /** Cobros con un pago que esta corrida dejó anotado para que lo revise una persona. */
  porRevisar: number;
  /** Pagos sin una orden donde anotarlos. Reintentar no lo arregla: quien llama debe avisar. */
  sinOrden: { proveedor: string; ref?: string; tx?: string; reciente: boolean }[];
}

const esPropio = (p: PagoRecibido): p is PagoPropio => Boolean(p.transactionId && p.orderRef);
const centavos = (monto: number) => Math.round(monto * 100);
const esExacto = (p: PagoPropio, a: Abono) => a.amountBob != null && p.requestedBob != null && centavos(a.amountBob) === centavos(p.requestedBob);
/** Sin fecha no se sabe: se avisa. */
const esReciente = (p: PagoRecibido) => p.abonos.some((a) => !a.paidAt || Date.now() - Date.parse(a.paidAt) < RECIENTE_MS);
const marcaPropia = (p: PagoPropio, a: Abono) => `${p.transactionId}:pago-${a.huella}`;

/** Marcas de estos pagos que ya constan en sus órdenes: la del cobro y la propia de cada pago. */
const leerAnotados = (d: Dependencias, proveedor: CardPaymentProvider, pagos: PagoPropio[]) =>
  d.commerce.pagosAnotados(
    proveedor.id,
    pagos.flatMap((p) => [p.transactionId, ...p.abonos.map((a) => marcaPropia(p, a))].map((transactionId) => ({ ref: p.orderRef, transactionId }))),
  );

/**
 * Pagos de este cobro que su orden no tiene anotados, y con qué marca anotarlos. La del cobro, que también
 * usan la página y el aviso, vale por un solo pago del monto solicitado. Los demás llevan la suya: así
 * ninguno queda oculto detrás de otro.
 */
function porAnotar(p: PagoPropio, anotados: Set<string>): { abono: Abono; marca: string }[] {
  let libre = true;
  return p.abonos.flatMap((abono) => {
    if (anotados.has(marcaPropia(p, abono))) return [];
    const marca = libre && esExacto(p, abono) ? p.transactionId : marcaPropia(p, abono);
    if (marca === p.transactionId) libre = false;
    return anotados.has(marca) ? [] : [{ abono, marca }];
  });
}

const MOTIVO_POR_ESTADO = { cancelled: "orden_anulada", paid: "orden_ya_confirmada", pending_payment: "monto_distinto" } as const;

async function revisarPago(d: Dependencias, proveedor: CardPaymentProvider, p: PagoPropio, anotados: Set<string>): Promise<"anotados" | "confirmados" | "por_revisar" | "sin_orden"> {
  const orden = await d.commerce.getOrder(p.orderRef);
  if (!orden) return "sin_orden";
  // Quizá el aviso la confirmó después de la lectura agrupada.
  const nuevos = porAnotar(p, orden.status === "paid" ? await leerAnotados(d, proveedor, [p]) : anotados);
  if (!nuevos.length) return "anotados";
  // Con la orden pendiente y un solo pago exacto, se confirma con la consulta del cobro. Lo demás solo se anota:
  // esa consulta informa el valor de la deuda, no lo abonado, y una orden cerrada ya no depende de ella.
  if (orden.status !== "pending_payment" || p.abonos.length > 1 || nuevos[0].marca !== p.transactionId) {
    const pagadaPorOtroCobro = orden.status === "paid" && orden.paymentReference !== `${proveedor.id}:${p.transactionId}`;
    const motivo = (a: Abono): MotivoRevision => {
      if (!esExacto(p, a)) return "monto_distinto";
      return pagadaPorOtroCobro ? "no_vigente" : MOTIVO_POR_ESTADO[orden.status];
    };
    let guardados = 0;
    await guardarYAvisar({ ref: p.orderRef, proveedor: proveedor.id, tx: p.transactionId, motivo: motivo(nuevos[0].abono) }, async () => {
      for (const { abono, marca } of nuevos) {
        const pago = { provider: proveedor.id, medio: proveedor.medio, transactionId: marca, amountBob: abono.amountBob, requestedBob: p.requestedBob, paidAt: abono.paidAt };
        if (await d.commerce.recordUnmatchedPayment(p.orderRef, { ...pago, reason: motivo(abono) })) guardados++;
      }
      return guardados > 0;
    });
    return guardados ? "por_revisar" : "anotados";
  }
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
    sinOrden.push({ proveedor: proveedor.id, ref: p.orderRef, tx: p.transactionId, reciente: esReciente(p) });
  };

  const revisar = async (p: PagoPropio, anotados: Set<string>) => {
    try {
      const r = await revisarPago(d, proveedor, p, anotados);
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
    const anotados = await leerAnotados(d, proveedor, propios);
    // En otro orden cada vez: los que siempre fallan no tapan a los demás.
    const cola = mezclar(propios.filter((p) => porAnotar(p, anotados).length));
    cuenta.anotados = propios.length - cola.length;
    pendientes = cola.length;
    await Promise.all(
      Array.from({ length: SIMULTANEOS }, async () => {
        for (let p; restante() >= MARGEN_PAGO_MS && (p = cola.shift()); ) await revisar(p, anotados);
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
