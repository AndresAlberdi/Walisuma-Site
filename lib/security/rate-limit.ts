/**
 * Limitador de solicitudes en memoria (ventana fija) por instancia de Cloud Run.
 * Es una defensa básica contra abuso de formularios y de emisión de QR; el control
 * perimetral recomendado es Cloud Armor (ver docs/DESPLIEGUE-GCP.md).
 */

import { isIP, isIPv6 } from "node:net";

interface Ventana {
  vence: number;
  cuenta: number;
}

/** Tope de entradas de cada memoria: acota el consumo aunque lleguen claves inventadas sin fin. */
export const MAX_VENTANAS = 10_000;
const PAUSA_BARRIDO_MS = 5_000;

/**
 * Cada uso tiene su propia memoria y su propio tope de entradas: llenar una, por ejemplo con tokens
 * inventados, no expulsa los cupos por IP ni reinicia el tope de emisiones de QR.
 */
export type UsoLimite = "cupos" | "tokens" | "emisiones";

const g = globalThis as unknown as {
  __walisumaLimites?: Map<string, Ventana>;
  __walisumaTokens?: Map<string, Ventana>;
  __walisumaEmisiones?: Map<string, Ventana>;
};
const memorias: Record<UsoLimite, Map<string, Ventana>> = {
  cupos: (g.__walisumaLimites ??= new Map()),
  tokens: (g.__walisumaTokens ??= new Map()),
  emisiones: (g.__walisumaEmisiones ??= new Map()),
};
const ultimoBarrido: Record<UsoLimite, number> = { cupos: 0, tokens: 0, emisiones: 0 };

export function permitir(clave: string, maximo: number, ventanaMs: number, ahora = Date.now(), uso: UsoLimite = "cupos"): boolean {
  const ventanas = memorias[uso];
  const v = ventanas.get(clave);
  if (!v || ahora >= v.vence) {
    // Se borra antes de insertar para que quede al final: el mapa va de la más antigua a la más nueva.
    ventanas.delete(clave);
    ventanas.set(clave, { vence: ahora + ventanaMs, cuenta: 1 });
    if (ventanas.size > MAX_VENTANAS) liberar(uso, ahora);
    return true;
  }
  v.cuenta += 1;
  return v.cuenta <= maximo;
}

/**
 * Borra las ventanas vencidas (cada una según su propia duración) y, si aún se supera el tope,
 * las más antiguas. El recorrido completo se hace como máximo una vez cada PAUSA_BARRIDO_MS.
 * Expulsar puede reiniciar un cupo ajeno: es el costo de no agotar la memoria de la instancia.
 */
function liberar(uso: UsoLimite, ahora: number) {
  const ventanas = memorias[uso];
  if (Math.abs(ahora - ultimoBarrido[uso]) >= PAUSA_BARRIDO_MS) {
    ultimoBarrido[uso] = ahora;
    for (const [k, x] of ventanas) if (ahora >= x.vence) ventanas.delete(k);
  }
  for (const k of ventanas.keys()) {
    if (ventanas.size <= MAX_VENTANAS) break;
    ventanas.delete(k);
  }
}

/**
 * IP del cliente según X-Forwarded-For. El último valor lo agrega Cloud Run con la IP que se
 * conectó; los anteriores los envía el propio visitante, y usarlos permite evadir el límite
 * cambiando la cabecera en cada solicitud. Por eso, sin proxies delante, solo vale el último.
 * `saltos` (TRUSTED_PROXY_HOPS) es el número de proxies propios delante de Cloud Run, como
 * Firebase Hosting: se descartan esos valores finales. Si la cadena es más corta (llamada
 * directa sin la cabecera), se usa el primero. Con saltos > 0, quien llame directamente a
 * *.run.app puede inventar el valor elegido, para evadir el límite o para gastar el cupo de otra
 * persona: el límite es entonces solo una capa adicional (docs/HOSTING-WALISUMA.md §6.3). Un
 * número mayor que el de proxies reales permite falsificarlo también a través del proxy.
 * En IPv6 se usa la red /64: un mismo visitante dispone de todas las direcciones de la suya.
 * Una IPv4 mapeada (`::ffff:0:0/96`, en cualquiera de sus escrituras) cuenta como la propia IPv4.
 * Se descarta el identificador de zona (`%...`): `isIPv6` lo admite, pero el balanceador nunca lo escribe.
 */
export function ipCliente(headers: Headers, saltos = 0): string {
  const cadena = headers.get("x-forwarded-for")?.split(",") ?? [];
  const ip = cadena[Math.max(0, cadena.length - 1 - saltos)]?.trim();
  const sinZona = ip?.split("%")[0];
  // Lo que no es una IP comparte un solo cupo: nunca se usa texto libre del visitante como clave.
  if (!sinZona || !isIP(sinZona)) return "desconocida";
  return isIPv6(sinZona) ? redIPv6(sinZona) : sinZona;
}

function redIPv6(ip: string): string {
  const g = expandirIPv6(ip);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join(".");
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

/** Ocho grupos de 16 bits de una IPv6 ya validada con isIPv6; una IPv4 final punteada ocupa dos grupos. */
function expandirIPv6(ip: string): number[] {
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a: string, b: string, c: string, d: string) =>
    `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`);
  const [izquierda, derecha] = hex.split("::").map((p) => (p ? p.split(":") : []));
  const ceros = derecha ? Array<string>(8 - izquierda.length - derecha.length).fill("0") : [];
  return [...izquierda, ...ceros, ...(derecha ?? [])].map((x) => parseInt(x, 16));
}
