/**
 * Enlaces a las redes sociales y al WhatsApp de Walisuma.
 *
 * El WhatsApp de Walisuma lo atiende el asistente de NovuChat (API de WhatsApp
 * Business), por eso el botón abre `wa.me` con el número oficial. Las URL se
 * construyen solo a partir de `CONTACTO` (configuración versionada): nunca de
 * parámetros de la petición ni de datos del visitante.
 */
import { CONTACTO } from "@/lib/content/sitio";

export const ORIGEN_SITIO = "https://walisuma.bo";

/** Prefijo con el que NovuChat reconoce que el contacto viene del sitio web. */
export const PREFIJO_ORIGEN = "Hola, vengo de walisuma.bo";

const LARGO_MAXIMO_NOMBRE = 120;

export type RedSocial = { id: "facebook" | "instagram" | "whatsapp"; etiqueta: string; href: string };

/** Número internacional sin signos (E.164 sin «+»): solo dígitos, 8 a 15. */
function numeroWhatsapp(numero: string): string {
  if (!/^\d{8,15}$/.test(numero)) throw new Error("CONTACTO.whatsapp debe tener solo dígitos (8 a 15)");
  return numero;
}

/** Solo URL https de los dominios esperados; una URL vacía significa «no publicada». */
function urlRed(url: string, dominios: readonly string[]): string | null {
  if (!url) return null;
  const u = new URL(url);
  if (u.protocol !== "https:" || !dominios.includes(u.hostname)) {
    throw new Error(`URL de red social no admitida: ${u.hostname}`);
  }
  return u.toString();
}

/** Quita caracteres de control e invisibles (p. ej. U+202E) y acota el largo sin partir emojis. */
function textoSeguro(texto: string, largo: number): string {
  const limpio = Array.from(texto.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim());
  return limpio.length > largo ? `${limpio.slice(0, largo - 1).join("")}…` : limpio.join("");
}

export function mensajeGeneral(): string {
  return `${PREFIJO_ORIGEN} y quisiera hacer una consulta.`;
}

export function mensajeProducto(nombre: string, slug: string): string {
  const url = `${ORIGEN_SITIO}/product/${encodeURIComponent(slug)}/`;
  return `${PREFIJO_ORIGEN} y quisiera consultar por el producto «${textoSeguro(nombre, LARGO_MAXIMO_NOMBRE)}»: ${url}`;
}

/** Enlace `wa.me` con el mensaje prellenado y codificado. */
export function enlaceWhatsapp(mensaje: string = mensajeGeneral()): string {
  return `https://wa.me/${numeroWhatsapp(CONTACTO.whatsapp)}?text=${encodeURIComponent(mensaje)}`;
}

/** Redes publicadas, en el orden en que se muestran. Las que no tienen URL se omiten. */
export function redesSociales(): RedSocial[] {
  const redes: RedSocial[] = [];
  const facebook = urlRed(CONTACTO.facebook, ["www.facebook.com", "facebook.com"]);
  if (facebook) redes.push({ id: "facebook", etiqueta: "Facebook de Walisuma", href: facebook });
  const instagram = urlRed(CONTACTO.instagram, ["www.instagram.com", "instagram.com"]);
  if (instagram) redes.push({ id: "instagram", etiqueta: "Instagram de Walisuma", href: instagram });
  redes.push({ id: "whatsapp", etiqueta: "WhatsApp de Walisuma", href: enlaceWhatsapp() });
  return redes;
}
