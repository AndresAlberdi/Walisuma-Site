/**
 * Limitador de solicitudes en memoria (ventana fija) por instancia de Cloud Run.
 * Es una defensa básica contra abuso de formularios y de emisión de QR; el control
 * perimetral recomendado es Cloud Armor (ver docs/DESPLIEGUE-GCP.md).
 */

interface Ventana {
  inicio: number;
  cuenta: number;
}

const g = globalThis as unknown as { __walisumaLimites?: Map<string, Ventana> };
const ventanas = (g.__walisumaLimites ??= new Map());

export function permitir(clave: string, maximo: number, ventanaMs: number, ahora = Date.now()): boolean {
  const v = ventanas.get(clave);
  if (!v || ahora - v.inicio >= ventanaMs) {
    ventanas.set(clave, { inicio: ahora, cuenta: 1 });
    if (ventanas.size > 10_000) {
      for (const [k, x] of ventanas) if (ahora - x.inicio >= ventanaMs) ventanas.delete(k);
    }
    return true;
  }
  v.cuenta += 1;
  return v.cuenta <= maximo;
}

/** IP del cliente: primer valor de X-Forwarded-For (lo fija el balanceador de Google). */
export function ipCliente(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "desconocida";
}
