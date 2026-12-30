import "server-only";
import { consultarEstado, separarReferenciaPago, type Dependencias, type EstadoOrden } from "../checkout/servicio";
import type { LimpiezaPedidos, PedidoSinPagar } from "../commerce/types";
import { registrar } from "../http";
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

type Resultado = "anulados" | "confirmados" | "tarjeta" | "por_revisar" | "sin_rastro" | "sin_proveedor" | "cobro_vigente" | "cambiaron" | "sin_tiempo" | "con_error";

/** El cobro terminó sin pago: ya no puede entrar dinero por él. */
const terminado = (e: EstadoOrden) => e.pago?.status === "expired" || e.pago?.status === "failed";

/** Por qué no se sigue con un pedido recién consultado; `null` si sigue sin pagar. */
function impedimento(e: EstadoOrden, p: PedidoSinPagar): Resultado | null {
  if (e.enRevision) return "por_revisar";
  if (e.orden.status === "paid") return "confirmados";
  if (e.orden.status !== "pending_payment" || e.orden.paymentReference !== p.paymentReference) return "cambiaron";
  // Sin respuesta del proveedor no se sabe si se pagó.
  return p.paymentReference && !e.pago ? "sin_proveedor" : null;
}

async function limpiarPedido(d: Dependencias, limpieza: LimpiezaPedidos, p: PedidoSinPagar, restante: () => number, sinComprobar: Set<string>): Promise<Resultado> {
  if (p.rastro === "revisar") return "por_revisar";
  // Hasta que exista la conciliación con la pasarela de tarjeta no se sabe si su enlace se pagó.
  if (p.rastro === "tarjeta") return "tarjeta";
  if (p.rastro === "desconocido") return "sin_rastro";
  if (p.paymentReference) {
    const cobro = separarReferenciaPago(p.paymentReference);
    const proveedor = cobro && (d.payments.id === cobro.proveedor ? d.payments : d.proveedorPago?.(cobro.proveedor));
    if (!cobro || !proveedor) return "sin_proveedor";
    if (proveedor.medio === "card") return "tarjeta";
    const no = impedimento(await consultarEstado(d, p.ref), p);
    if (no) return no;
    if (!proveedor.cancel) return "cobro_vigente";
    // Falla si está pagado o en revisión.
    await proveedor.cancel(cobro.tx);
  }
  const estado = await consultarEstado(d, p.ref);
  const no = impedimento(estado, p);
  if (no) return no;
  if (p.paymentReference && !terminado(estado)) return "cobro_vigente";
  if (restante() < MARGEN_ANULAR_MS) return "sin_tiempo";

  sinComprobar.add(p.ref);
  let falla: unknown;
  let anulado = false;
  try {
    anulado = await limpieza.anularSinPagar(p);
  } catch (e) {
    // Odoo pudo anularlo aunque la respuesta no llegara: se comprueba igual.
    falla = e;
  }
  // Si entró un pago mientras se anulaba, esto lo anota en el pedido y emite `pago_revisar`.
  const despues = await consultarEstado(d, p.ref);
  if (despues.orden.status === "cancelled" && p.paymentReference && despues.orden.paymentReference !== p.paymentReference) {
    registrar("ERROR", "Se anuló un pedido que acababa de recibir otro cobro", { ref: p.ref });
  }
  sinComprobar.delete(p.ref);
  if (falla && despues.orden.status !== "cancelled") throw falla;
  return anulado || falla ? "anulados" : "cambiaron";
}

/** `restante` da los milisegundos que quedan para toda la limpieza. */
export async function limpiarPedidos(d: Dependencias, restante: () => number): Promise<void> {
  const { limpieza } = d.commerce;
  if (!limpieza) {
    registrar("WARNING", "LIMPIEZA_PEDIDOS está encendida, pero este origen de pedidos no la admite");
    return;
  }
  const cuenta: Partial<Record<Resultado, number>> = {};
  const sinComprobar = new Set<string>();
  const hasta = corteLimpieza(new Date(), d.minutosQr);
  let completa = false;

  const recorrer = async () => {
    let despuesDe = 0;
    while (restante() >= MARGEN_PEDIDO_MS) {
      const lote = await limpieza.pedidosSinPagar({ hasta, despuesDe, limite: LOTE });
      const cola = [...lote];
      await Promise.all(
        Array.from({ length: SIMULTANEOS }, async () => {
          for (let p; restante() >= MARGEN_PEDIDO_MS && (p = cola.shift()); ) {
            let r: Resultado;
            try {
              r = await limpiarPedido(d, limpieza, p, restante, sinComprobar);
            } catch (e) {
              r = "con_error";
              // Solo el tipo: el mensaje de Odoo puede traer datos del cliente.
              registrar("WARNING", "La limpieza no pudo revisar un pedido", { ref: p.ref, error: (e as Error).name });
            }
            cuenta[r] = (cuenta[r] ?? 0) + 1;
          }
        }),
      );
      if (cola.length) return;
      if (lote.length < LOTE) {
        completa = true;
        return;
      }
      despuesDe = lote[lote.length - 1].id;
    }
  };

  try {
    await conLimite(recorrer(), Math.max(0, restante()));
  } catch (e) {
    registrar("ERROR", "La limpieza de pedidos se interrumpió", { error: (e as Error).name });
  }
  for (const ref of sinComprobar) registrar("ERROR", "Pedido anulado sin comprobar si entró un pago", { ref });
  registrar("INFO", "Limpieza de pedidos terminada", { ...cuenta, completa });
}
