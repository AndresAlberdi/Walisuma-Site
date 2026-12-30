/**
 * Conversión y formato de moneda. Los cálculos usan centavos enteros para evitar
 * errores de coma flotante en montos que se cobran (el QR boliviano cobra en BOB).
 */

const aCentavos = (n: number) => Math.round((n + Number.EPSILON) * 100);

/** Convierte USD a BOB con redondeo a centavos (mitad hacia arriba). */
export function usdABob(montoUsd: number, tasa: number): number {
  if (!Number.isFinite(montoUsd) || montoUsd < 0) throw new RangeError("Monto USD inválido");
  if (!Number.isFinite(tasa) || tasa <= 0) throw new RangeError("Tipo de cambio inválido");
  return aCentavos(montoUsd * tasa) / 100;
}

const fmtUsd = new Intl.NumberFormat("es-BO", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtBob = new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatoUsd(n: number): string {
  return fmtUsd.format(n).replace(/\s/g, "");
}

export function formatoBob(n: number): string {
  return `Bs ${fmtBob.format(n)}`;
}

export function formatoRangoUsd(min: number, max: number): string {
  return min === max ? formatoUsd(min) : `${formatoUsd(min)} – ${formatoUsd(max)}`;
}

/** Mensaje al cliente cuando no hay un tipo de cambio vigente para cobrar en bolivianos. */
export const MENSAJE_TASA_VENCIDA = "En este momento no podemos cobrar en bolivianos porque el tipo de cambio oficial no está actualizado. Intente más tarde.";

/** Zona horaria de Bolivia (UTC−4, sin horario de verano): la del BCB y la de Walisuma. */
export const ZONA_BOLIVIA = "America/La_Paz";

const fmtFecha = new Intl.DateTimeFormat("en-CA", { timeZone: ZONA_BOLIVIA, year: "numeric", month: "2-digit", day: "2-digit" });

/** Fecha civil (AAAA-MM-DD) del instante dado en Bolivia. */
export function fechaBolivia(ahora: Date): string {
  return fmtFecha.format(ahora);
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Días civiles transcurridos desde `fecha` (AAAA-MM-DD) hasta el día de `ahora` en Bolivia. */
export function diasDesde(fecha: string, ahora: Date): number {
  if (!FECHA.test(fecha)) throw new RangeError("Fecha inválida");
  const a = Date.parse(`${fecha}T00:00:00Z`);
  const b = Date.parse(`${fechaBolivia(ahora)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * Vigencia de una tasa según la fecha desde la que rige (la «vigencia» del TCO del BCB).
 * El BCB publica solo en días hábiles y el último TCO rige fines de semana y feriados, por
 * eso se admite una antigüedad máxima en días (no se exige la tasa de hoy). Sin fecha, o con
 * una fecha futura imposible de interpretar, la tasa se considera vencida.
 */
export function vigenciaTasa(fecha: string | null, ahora: Date, maxDias: number): { antiguedadDias: number | null; vencida: boolean } {
  if (!fecha) return { antiguedadDias: null, vencida: true };
  const fechaCivil = fecha.slice(0, 10);
  if (!FECHA.test(fechaCivil)) return { antiguedadDias: null, vencida: true };
  const antiguedadDias = diasDesde(fechaCivil, ahora);
  return { antiguedadDias, vencida: antiguedadDias < 0 || antiguedadDias > maxDias };
}

/** «AAAA-MM-DD» → «DD/MM/AAAA», para mostrar la fecha de vigencia de la tasa. */
export function fechaCorta(fecha: string): string {
  const [a, m, d] = fecha.slice(0, 10).split("-");
  return a && m && d ? `${d}/${m}/${a}` : fecha;
}
