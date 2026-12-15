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
