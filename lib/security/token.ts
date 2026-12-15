import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Token de acceso a la página de una orden: HMAC-SHA256 de la referencia.
 * Evita que alguien consulte órdenes ajenas adivinando referencias secuenciales de Odoo.
 */
export function tokenOrden(ref: string, secreto: string): string {
  return createHmac("sha256", secreto).update(`orden:${ref}`).digest("base64url").slice(0, 32);
}

export function tokenOrdenValido(ref: string, token: string | null | undefined, secreto: string): boolean {
  if (!token || token.length !== 32) return false;
  const a = Buffer.from(tokenOrden(ref, secreto));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
