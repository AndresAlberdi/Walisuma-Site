/**
 * Hora del servidor en el navegador: un dispositivo con la hora mal puesta no debe dar por
 * vencido un cobro vigente ni por vigente uno vencido. Funciones puras, aptas para el cliente.
 */

/** Único formato de `Date` que emiten los servidores HTTP (RFC 9110, IMF-fixdate). */
const FECHA_HTTP = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Milisegundos que hay que sumar al reloj del dispositivo para obtener el del servidor, a partir
 * de la cabecera `Date` de una respuesta sin caché. Devuelve null si falta o es inválida.
 */
export function desfaseReloj(cabeceraDate: string | null, ahoraDispositivo: number): number | null {
  if (!cabeceraDate || !FECHA_HTTP.test(cabeceraDate)) return null;
  const servidor = Date.parse(cabeceraDate);
  return Number.isNaN(servidor) ? null : servidor - ahoraDispositivo;
}

/**
 * `Date` viene en segundos enteros: entre una respuesta y otra el desfase oscila. Solo se
 * reemplaza si cambia de verdad, para que la cuenta regresiva no retroceda.
 */
export function ajustarDesfase(anterior: number, nuevo: number | null): number {
  return nuevo !== null && Math.abs(nuevo - anterior) > 2000 ? nuevo : anterior;
}

/** Milisegundos que faltan para `vence` según el reloj del servidor; nunca negativo. */
export function tiempoRestante(vence: string, ahoraDispositivo: number, desfase: number): number {
  return Math.max(0, new Date(vence).getTime() - (ahoraDispositivo + desfase));
}
