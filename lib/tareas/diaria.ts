import "server-only";
import { registrarAlerta } from "../alertas";
import type { CommerceProvider } from "../commerce/types";
import { registrar } from "../http";
import type { Conciliacion } from "./conciliacion";
import { conLimite } from "./limite";

/**
 * Control diario de los pagos por revisar. Cubre lo que el aviso inmediato no ve: una nota «REVISAR»
 * que quedó en Odoo sin su registro, y el silencio (si esto no corre, avisa el vigilante externo).
 *
 * El control solo lee, así que puede repetirse. Cloud Run corta la solicitud a los 60 s; el peor caso
 * suma 51: 5 de las claves de Google, 30 de lectura y dos avisos de 8. Con la tarjeta encendida, su
 * conciliación usa lo que el control deje de esos 30: si falla, la tarea también, y ese día no se anula
 * nada. La limpieza de pedidos, si está encendida, va al final y usa solo lo que sobre.
 */
const VENTANA_MS = 72 * 3_600_000;
const LECTURA_MS = 30_000;
const AVISO_MS = 8_000;
const INTENTOS_AVISO = 2;
/** Contado desde que empieza la tarea. Con los 5 s de las claves de Google, termina a los 55. */
const FIN_LIMPIEZA_MS = 50_000;

/** Avisa al vigilante externo (Healthchecks.io). Su dirección es un secreto: nunca se registra, ni dentro de un error. */
async function avisarVigilante(direccion: string, bien: boolean): Promise<boolean> {
  const url = new URL(direccion);
  if (!bien) url.pathname = `${url.pathname.replace(/\/+$/, "")}/fail`;
  for (let i = 0; i < INTENTOS_AVISO; i++) {
    try {
      const r = await fetch(url.href, { method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(AVISO_MS) });
      // Responde 200 «OK (not found)» si el control no existe.
      if (r.ok && !(await r.text()).startsWith("OK (")) return true;
    } catch {
      // Se reintenta.
    }
  }
  registrar("ERROR", "El vigilante externo no recibió el aviso de la tarea diaria");
  return false;
}

const diaEnLaPaz = () => new Intl.DateTimeFormat("en-US", { timeZone: "America/La_Paz", weekday: "short" }).format(new Date());

/**
 * Devuelve `false` si no pudo leer, conciliar o avisar: conviene reintentar. Que haya pagos por revisar no es un error.
 * `conciliar` recibe cuánto tiempo le queda; no se llama si el control falló.
 * `limpiar` recibe cuánto tiempo le queda; no se llama si el control falló, y su resultado no cambia el de la tarea.
 */
export async function ejecutarTareaDiaria(
  commerce: Pick<CommerceProvider, "contarPagosPorRevisar">,
  vigilante: string | undefined,
  limpiar?: (restante: () => number) => Promise<void>,
  conciliar?: (restante: () => number) => Promise<Conciliacion>,
): Promise<boolean> {
  const inicio = performance.now();
  if (!vigilante) {
    registrar("ERROR", "Falta VIGILANTE_URL para la tarea diaria");
    return false;
  }
  let porRevisar: number | null = null;
  try {
    porRevisar = await conLimite(commerce.contarPagosPorRevisar(new Date(Date.now() - VENTANA_MS)), LECTURA_MS);
  } catch (e) {
    registrar("ERROR", "La tarea diaria no pudo leer los pagos por revisar", { error: (e as Error).message });
  }
  const quedan = (fin: number) => () => fin - (performance.now() - inicio);
  const c = porRevisar === null ? undefined : await conciliar?.(quedan(LECTURA_MS));
  // Los pagos sin orden que no son recientes se recuerdan los martes: el lunes, el correo podría mostrar solo la prueba.
  const dia = diaEnLaPaz();
  const sinOrden = (c?.sinOrden ?? []).filter((p) => p.reciente || dia === "Tue");
  const avisado = await avisarVigilante(vigilante, porRevisar === 0 && (!c || (c.bien && !c.porRevisar && !sinOrden.length)));
  // También si la tarea va a fallar: Cloud Scheduler no dice si queda otro intento, y es mejor repetirla que perderla.
  for (const { proveedor, ref, tx } of sinOrden) registrarAlerta("pago_revisar", { proveedor, ref, tx, motivo: "orden_inexistente" });
  if (porRevisar === null || !avisado || c?.bien === false) return false;
  // Recorre la misma alerta que un pago real. Va al final para no repetirse en los reintentos.
  if (dia === "Mon") registrarAlerta("pago_revisar", { motivo: "prueba_semanal" });
  const conciliacion = c && { conciliadosPorRevisar: c.porRevisar, sinOrden: c.sinOrden.length };
  registrar(porRevisar || c?.porRevisar || c?.sinOrden.length ? "WARNING" : "INFO", "Tarea diaria terminada", { porRevisar, ...conciliacion });
  await limpiar?.(quedan(FIN_LIMPIEZA_MS));
  return true;
}
