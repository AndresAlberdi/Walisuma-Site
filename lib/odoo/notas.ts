/**
 * Rastro de los cobros en las notas del pedido. Aparte de `provider.ts` para que
 * `scripts/comprobar-odoo.mts` lo lea igual que el sitio: Node lo ejecuta sin compilar,
 * así que aquí solo se importan tipos.
 */
import type { CobrosAnotados, PedidoSinPagar, RastroCobro } from "../commerce/types";

/** `origin` de los pedidos que crea el sitio. */
export const ORIGEN = "walisuma.bo";
export const MARCA_REVISION = "[revisar:";

export const NOTA_COMPRA = "Datos de esta compra";
export const NOTA_TARJETA = "Cobro con tarjeta emitido";
export const NOTA_QR = "QR emitido";

/** El primer texto de una nota, hasta la siguiente etiqueta HTML. Solo para compararlo, no para mostrarlo. */
export const primerTexto = (nota: string) => /^(?:\s*<[^>]*>)*([^<]*)/.exec(nota)![1].trim();

/** Los cobros emitidos y los pagos por revisar que constan en las notas de un pedido. */
export function leerCobros(notas: (string | false)[]): CobrosAnotados {
  const cuerpos = notas.map((n) => n || "");
  const emitidos = cuerpos.map(primerTexto).flatMap((t): CobrosAnotados["emitidos"] => {
    const medio = t.startsWith(NOTA_QR) ? "qr" : t.startsWith(NOTA_TARJETA) ? "card" : null;
    if (!medio) return [];
    const m = /^[^(]*\(([^)]+)\) por Bs (\d+\.\d{2}) .*transacción (\S+)$/.exec(t);
    return [m ? { medio, proveedor: m[1], tx: m[3], amountBob: Number(m[2]) } : { medio }];
  });
  // Sin «[» adentro y con tope de largo: un texto hostil que repite la marca no debe congelar el servidor.
  const porRevisar = cuerpos.flatMap((c) => [...c.matchAll(/\[revisar:([^[\]\s]{1,250})\]/g)].map((m) => m[1]));
  return { emitidos, porRevisar };
}

/** Lee el rastro de las notas que escribe `provider.ts`: `NOTA_…`, `[pago:` y `[revisar:`. */
export function leerRastro(referencia: string | null, notas: (string | false)[]): Pick<PedidoSinPagar, "rastro" | "cobrosQr"> {
  const cuerpos = notas.map((n) => n || "");
  const textos = cuerpos.map(primerTexto);
  const emitidos = textos.filter((t) => t.startsWith(NOTA_QR));
  const cobrosQr = emitidos.flatMap((t) => {
    const m = /^QR emitido \(([^)]+)\) .*transacción (\S+)$/.exec(t);
    return m ? [{ proveedor: m[1], tx: m[2] }] : [];
  });
  const rastro = (): RastroCobro => {
    // Las marcas van al final: se buscan en la nota entera.
    if (cuerpos.some((c) => c.includes(MARCA_REVISION) || c.includes("[pago:")) || textos.some((t) => t.startsWith("Pago QR confirmado"))) return "revisar";
    if (textos.some((t) => t.startsWith(NOTA_TARJETA))) return "tarjeta";
    if (cobrosQr.length < emitidos.length) return "desconocido";
    if (!referencia) return !emitidos.length && textos.some((t) => t.startsWith(NOTA_COMPRA)) ? "sin_cobro" : "desconocido";
    return cobrosQr.some((c) => `${c.proveedor}:${c.tx}` === referencia) ? "qr" : "desconocido";
  };
  return { rastro: rastro(), cobrosQr };
}
