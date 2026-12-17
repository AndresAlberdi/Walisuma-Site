/**
 * Limitador de solicitudes en memoria (ventana fija) por instancia de Cloud Run.
 * Es una defensa básica contra abuso de formularios y de emisión de QR; el control
 * perimetral recomendado es Cloud Armor (ver docs/DESPLIEGUE-GCP.md).
 */

import { isIPv6 } from "node:net";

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

/**
 * IP del cliente: último valor de X-Forwarded-For, el que agrega Cloud Run con la IP que se
 * conectó. Los anteriores los envía el propio visitante: usarlos permite evadir el límite
 * cambiando la cabecera en cada solicitud. Si se antepone un balanceador HTTPS, este agrega
 * además su propia IP y hay que ajustar la posición (docs/ARQUITECTURA.md §5).
 * En IPv6 se usa la red /64: un mismo visitante dispone de todas las direcciones de la suya.
 */
export function ipCliente(headers: Headers): string {
  const ip = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (!ip) return "desconocida";
  return isIPv6(ip) ? redIPv6(ip) : ip;
}

function redIPv6(ip: string): string {
  const ipv4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (ipv4) return ipv4;
  const [izquierda, derecha] = ip.split("::").map((p) => (p ? p.split(":") : []));
  const ceros = derecha ? Array<string>(8 - izquierda.length - derecha.length).fill("0") : [];
  const grupos = [...izquierda, ...ceros, ...(derecha ?? [])];
  return `${grupos.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
