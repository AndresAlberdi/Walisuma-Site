import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Token de acceso a la página de una orden. Evita que alguien consulte órdenes ajenas
 * adivinando referencias secuenciales de Odoo.
 *
 * Formato v2: `v2.<vencimiento en segundos unix, base 36>.<HMAC-SHA256>`. El vencimiento va
 * dentro de lo firmado: no se puede alargar sin el secreto. Un token que haya quedado en un
 * registro deja de servir al vencer. Los tokens v1 (sin vencimiento, anteriores al
 * 30/12/2026) ya no se aceptan.
 */

const VERSION = "v2";
const LARGO_FIRMA = 32;
const LARGO_MAXIMO = 64;

function firma(ref: string, vence: string, secreto: string): string {
  return createHmac("sha256", secreto).update(`orden:${VERSION}:${ref}:${vence}`).digest("base64url").slice(0, LARGO_FIRMA);
}

export function tokenOrden(ref: string, secreto: string, opciones: { diasVigencia: number; ahora?: number }): string {
  const ahora = opciones.ahora ?? Date.now();
  if (!Number.isInteger(opciones.diasVigencia) || opciones.diasVigencia < 1) throw new RangeError("Vigencia del token inválida");
  const vence = Math.floor(ahora / 1000 + opciones.diasVigencia * 86_400).toString(36);
  return `${VERSION}.${vence}.${firma(ref, vence, secreto)}`;
}

export function tokenOrdenValido(ref: string, token: string | null | undefined, secreto: string, ahora = Date.now()): boolean {
  if (!token || token.length > LARGO_MAXIMO) return false;
  const partes = token.split(".");
  if (partes.length !== 3 || partes[0] !== VERSION) return false;
  const [, vence, recibida] = partes;
  if (!/^[0-9a-z]{1,10}$/.test(vence) || !/^[A-Za-z0-9_-]{32}$/.test(recibida)) return false;
  // Comparar antes de mirar el vencimiento: el tiempo de respuesta no distingue un token
  // vencido de uno falso.
  const a = Buffer.from(firma(ref, vence, secreto));
  const b = Buffer.from(recibida);
  const firmaOk = a.length === b.length && timingSafeEqual(a, b);
  return firmaOk && Math.floor(ahora / 1000) <= parseInt(vence, 36);
}

/** Token de una orden con la vigencia configurada (`ORDER_TOKEN_TTL_DAYS`). */
export function tokenOrdenDeConfig(ref: string, c: { orderTokenSecret: string; ORDER_TOKEN_TTL_DAYS: number }, ahora?: number): string {
  return tokenOrden(ref, c.orderTokenSecret, { diasVigencia: c.ORDER_TOKEN_TTL_DAYS, ahora });
}
