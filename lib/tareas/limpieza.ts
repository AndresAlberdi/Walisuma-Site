import "server-only";
import { randomInt } from "node:crypto";
import { registrarAlerta } from "../alertas";
import { consultarEstado, procesarEvento, separarReferenciaPago, type Dependencias, type EstadoOrden } from "../checkout/servicio";
import type { LimpiezaPedidos, PedidoSinPagar } from "../commerce/types";
import { registrar } from "../http";
import type { EventoPago, ProveedorPago } from "../payments/types";
import { conLimite } from "./limite";

/**
 * Limpieza diaria de pedidos web sin pagar (`docs/PAGOS-QR.md` §1.3). Corre al final de la tarea diaria,
 * apagada salvo LIMPIEZA_PEDIDOS=true. Ante cualquier duda no toca el pedido y lo cuenta; lo que no
 * alcanza a revisar queda para el día siguiente.
 */
const LOTE = 100;
const SIMULTANEOS = 3;
/** Con menos tiempo que este no se empieza otro pedido. */
const MARGEN_PEDIDO_MS = 15_000;
/** Con menos tiempo que este no se anula: hay que alcanzar a comprobar el pago después. */
const MARGEN_ANULAR_MS = 10_000;

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
/** Bolivia no usa horario de verano. */
const DESFASE_BOLIVIA_MS = 4 * HORA_MS;
const ESPERA_TRAS_EL_DIA_MS = 6 * HORA_MS;

/**
 * Un cobro vence al terminar su vigencia, que ManejoQRSimple cuenta en horas enteras. Desde ahí se espera
 * a que termine ese día en Bolivia y 6 horas más. Devuelve el último cambio que un pedido puede tener
 * para que ese plazo ya se haya cumplido.
 */
export function corteLimpieza(ahora: Date, minutosQr: number): Date {
  const local = ahora.getTime() - ESPERA_TRAS_EL_DIA_MS - DESFASE_BOLIVIA_MS;
  const inicioDelDia = Math.floor(local / DIA_MS) * DIA_MS + DESFASE_BOLIVIA_MS;
  // Un segundo menos: lo que vence justo a medianoche ya es del día siguiente.
  return new Date(inicioDelDia - Math.ceil(minutosQr / 60) * HORA_MS - 1000);
}

type Resultado =
  | "anulados" | "confirmados" | "tarjeta" | "por_revisar" | "sin_rastro" | "sin_proveedor"
  | "cobro_vigente" | "cambiaron" | "rechazados" | "sin_tiempo" | "sin_comprobar" | "con_error";

type Cobro = PedidoSinPagar["cobrosQr"][number];

/** El cobro terminó sin pago: ya no puede entrar dinero por él. */
const terminado = (e: EventoPago | null) => e?.status === "expired" || e?.status === "failed";
const conDinero = (e: EventoPago) => e.status === "paid" || Boolean(e.inReview);

const proveedorDe = (d: Dependencias, id: string): ProveedorPago | null => (d.payments.id === id ? d.payments : (d.proveedorPago?.(id) ?? null));

/** Vuelve a consultar el cobro y aplica o anota su pago, con su alerta. Lanza si no pudo. */
const aplicarPago = (d: Dependencias, ref: string, proveedor: ProveedorPago, pago: EventoPago) =>
  procesarEvento(d, { ...pago, orderRef: ref, status: "paid" }, proveedor);

/** Por qué no se sigue con un pedido recién consultado; `null` si sigue sin pagar. */
function impedimento(e: EstadoOrden, p: PedidoSinPagar): Resultado | null {
  if (e.enRevision) return "por_revisar";
  if (e.orden.status === "paid") return "confirmados";
  if (e.orden.status !== "pending_payment" || e.orden.paymentReference !== p.paymentReference) return "cambiaron";
  // Sin respuesta del proveedor no se sabe si se pagó.
  return p.paymentReference && !e.pago ? "sin_proveedor" : null;
}

/**
 * Anula un cobro y devuelve cómo quedó. Al anular, el proveedor puede descubrir un pago tardío: ahí
 * devuelve ese pago, para anotarlo el mismo día. Si no anuló y no hay dinero, o no pudo releerlo, lanza.
 */
async function anularCobro(proveedor: ProveedorPago, tx: string): Promise<EventoPago> {
  let falla: unknown;
  await proveedor.cancel?.(tx).catch((e: unknown) => (falla = e));
  const estado = await proveedor.getStatus(tx);
  if (falla && !conDinero(estado)) throw falla;
  return estado;
}

/** Cierra un QR que ya no es el vigente. `null` si terminó sin pago. */
async function cerrarAnterior(d: Dependencias, ref: string, proveedor: ProveedorPago, tx: string): Promise<Resultado | null> {
  let estado = await proveedor.getStatus(tx);
  // La transacción sale del texto de una nota: no se toca un cobro de otro pedido.
  if (estado.orderRef !== ref) return "sin_rastro";
  // Uno vencido también se cierra: así el proveedor vuelve a consultar al banco. Si no puede, lanza.
  if (!conDinero(estado) && estado.status !== "failed") estado = await anularCobro(proveedor, tx);
  if (conDinero(estado)) {
    await aplicarPago(d, ref, proveedor, estado);
    return "por_revisar";
  }
  return terminado(estado) ? null : "cobro_vigente";
}

/** Después de anular: ¿quedó anulado, con el mismo cobro y sin un pago perdido? Lanza si no pudo saberlo. */
async function comprobarAnulado(d: Dependencias, p: PedidoSinPagar, proveedor: ProveedorPago | null, vigente: Cobro | null, porVerificar: Map<string, Cobro | null>): Promise<boolean> {
  if (proveedor && vigente) {
    const estado = await proveedor.getStatus(vigente.tx);
    if (conDinero(estado)) await aplicarPago(d, p.ref, proveedor, estado);
    else if (!terminado(estado)) return false;
  }
  const orden = await d.commerce.getOrder(p.ref);
  if (orden && orden.paymentReference !== p.paymentReference) {
    porVerificar.set(p.ref, separarReferenciaPago(orden.paymentReference));
    return false;
  }
  return orden?.status === "cancelled";
}

async function limpiarPedido(d: Dependencias, limpieza: LimpiezaPedidos, p: PedidoSinPagar, restante: () => number, porVerificar: Map<string, Cobro | null>): Promise<Resultado> {
  if (p.rastro === "revisar") return "por_revisar";
  // Su enlace no se puede anular. La conciliación diaria busca esos pagos, pero falta probarla con la pasarela.
  if (p.rastro === "tarjeta") return "tarjeta";
  if (p.rastro === "desconocido") return "sin_rastro";

  const vigente = separarReferenciaPago(p.paymentReference);
  const proveedor = vigente && proveedorDe(d, vigente.proveedor);
  if (vigente && proveedor) {
    if (proveedor.medio === "card") return "tarjeta";
    const no = impedimento(await consultarEstado(d, p.ref), p);
    if (no) return no;
  } else if (p.paymentReference) return "sin_proveedor";

  for (const c of p.cobrosQr) {
    if (c.tx === vigente?.tx && c.proveedor === vigente.proveedor) continue;
    if (restante() < MARGEN_ANULAR_MS) return "sin_tiempo";
    const emisor = proveedorDe(d, c.proveedor);
    if (!emisor) return "sin_proveedor";
    const no = await cerrarAnterior(d, p.ref, emisor, c.tx);
    if (no) return no;
  }
  // Si descubre un pago, lo aplica o anota la consulta que sigue.
  if (vigente && proveedor) await anularCobro(proveedor, vigente.tx);

  const estado = await consultarEstado(d, p.ref);
  const no = impedimento(estado, p);
  if (no) return no;
  if (vigente && !terminado(estado.pago)) return "cobro_vigente";
  if (restante() < MARGEN_ANULAR_MS) return "sin_tiempo";

  // Desde aquí, todo lo que no termine de comprobarse se avisa: mañana el pedido ya no está en la lista.
  porVerificar.set(p.ref, vigente);
  // Si no se sabe qué hizo Odoo, se comprueba igual.
  const r = await limpieza.anular(p).catch(() => "incierto" as const);
  if (r === "cambio" || r === "rechazado") {
    porVerificar.delete(p.ref);
    return r === "cambio" ? "cambiaron" : "rechazados";
  }
  if (!(await comprobarAnulado(d, p, proveedor, vigente, porVerificar).catch(() => false))) return "sin_comprobar";
  porVerificar.delete(p.ref);
  return "anulados";
}

/** Un pago que Odoo no dejó aplicar no puede quedar solo como un error más de la limpieza. */
async function avisarPagoSinAplicar(d: Dependencias, p: PedidoSinPagar) {
  const vigente = separarReferenciaPago(p.paymentReference);
  const otros = p.cobrosQr.filter((c) => `${c.proveedor}:${c.tx}` !== p.paymentReference);
  for (const c of vigente ? [vigente, ...otros] : otros) {
    const estado = await proveedorDe(d, c.proveedor)?.getStatus(c.tx).catch(() => null);
    // Los anteriores salen del texto de una nota: pueden ser de otro pedido.
    if (estado && conDinero(estado) && (c === vigente || estado.orderRef === p.ref)) registrarAlerta("pago_revisar", { ref: p.ref, ...c, motivo: "sin_registrar" });
  }
}

/** Orden distinto cada día: así los pedidos que siempre gastan tiempo no tapan a los demás. */
export function mezclar<T>(lista: T[]): T[] {
  const r = [...lista];
  for (let i = r.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

/** `restante` da los milisegundos que quedan para toda la limpieza. */
export async function limpiarPedidos(d: Dependencias, restante: () => number): Promise<void> {
  const { limpieza } = d.commerce;
  if (!limpieza) {
    registrar("WARNING", "LIMPIEZA_PEDIDOS está encendida, pero este origen de pedidos no la admite");
    return;
  }
  const cuenta: Partial<Record<Resultado, number>> = {};
  const porVerificar = new Map<string, Cobro | null>();
  let pendientes: number | undefined;

  const revisar = async (p: PedidoSinPagar) => {
    let r: Resultado;
    try {
      r = await limpiarPedido(d, limpieza, p, restante, porVerificar);
    } catch (e) {
      r = "con_error";
      // Solo el tipo: el mensaje de Odoo puede traer datos del cliente.
      registrar("WARNING", "La limpieza no pudo revisar un pedido", { ref: p.ref, error: (e as Error).name });
      await avisarPagoSinAplicar(d, p);
    }
    cuenta[r] = (cuenta[r] ?? 0) + 1;
    pendientes!--;
  };

  const recorrer = async () => {
    if (restante() < MARGEN_PEDIDO_MS) return;
    const hasta = corteLimpieza(new Date(), d.minutosQr);
    const ids = mezclar(await limpieza.pedidosSinPagar(hasta));
    pendientes = ids.length;
    while (ids.length && restante() >= MARGEN_PEDIDO_MS) {
      // La lectura puede devolverlos en otro orden.
      const delLote = ids.splice(0, LOTE);
      const lote = mezclar(await limpieza.leer(delLote, hasta));
      // Los que cambiaron desde la lista ya no están vencidos.
      pendientes -= delLote.length - lote.length;
      await Promise.all(
        Array.from({ length: SIMULTANEOS }, async () => {
          for (let p; restante() >= MARGEN_PEDIDO_MS && (p = lote.shift()); ) await revisar(p);
        }),
      );
    }
  };

  try {
    await conLimite(recorrer(), Math.max(0, restante()));
  } catch (e) {
    registrar("ERROR", "La limpieza de pedidos se interrumpió", { error: (e as Error).name });
  }
  for (const [ref, cobro] of porVerificar) registrarAlerta("cobro_por_verificar", { ref, ...cobro, motivo: "anulacion_sin_comprobar" });
  // Sin `pendientes`, ni siquiera se pudo leer la lista.
  registrar(pendientes === 0 ? "INFO" : "WARNING", "Limpieza de pedidos terminada", { ...cuenta, pendientes });
}
