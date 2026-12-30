/**
 * Token de acceso a un pedido en el navegador. La página del pedido lo recibe en el
 * fragmento (`#t=`), que el navegador no envía al servidor: no queda en los registros
 * de solicitudes del alojamiento ni en el Referer. Las llamadas a la API lo envían en la
 * cabecera `CABECERA_TOKEN_PEDIDO`, nunca en la URL.
 * Sin dependencias de servidor: lo usan los componentes de cliente y la API.
 */

export const CABECERA_TOKEN_PEDIDO = "x-pedido-token";

/** Forma de la referencia de un pedido. */
export const REF_VALIDA = /^[A-Za-z0-9/_-]{3,40}$/;

/** Ruta de la página de un pedido, con el token en el fragmento. */
export function rutaPedido(ref: string, token: string): string {
  return `/pago/pedido/${encodeURIComponent(ref)}/#t=${encodeURIComponent(token)}`;
}

/**
 * Lee el token de la ubicación: primero del fragmento y, si no está, del parámetro `?t=`
 * de los enlaces anteriores. `legado` indica que hay que quitarlo de la URL visible.
 */
export function tokenDeUbicacion(hash: string, search: string): { token: string; legado: boolean } {
  const fragmento = new URLSearchParams(hash.replace(/^#/, "")).get("t");
  if (fragmento) return { token: fragmento, legado: false };
  const consulta = new URLSearchParams(search).get("t");
  return consulta ? { token: consulta, legado: true } : { token: "", legado: false };
}

/**
 * Vencimiento de un token v2 (`v2.<segundos unix en base 36>.<firma>`), solo para mostrarlo.
 * No valida nada: la firma y el vencimiento los comprueba el servidor.
 */
export function vencimientoDeToken(token: string): Date | null {
  const m = /^v2\.([0-9a-z]{1,10})\./.exec(token);
  return m ? new Date(parseInt(m[1], 36) * 1000) : null;
}

const claveToken = (ruta: string) => `walisuma.pedido.${ruta}`;

/**
 * Quita el token de la dirección visible mientras un tercero (el anti-bot) está en la página, y
 * lo guarda en la pestaña para que recargar siga funcionando. Devuelve la función que lo repone,
 * para que el enlace se pueda volver a guardar; no hace nada si ya se navegó a otra página.
 */
export function ocultarTokenDePedido(): () => void {
  const { pathname, search, hash } = window.location;
  const { token } = tokenDeUbicacion(hash, search);
  if (!token) return () => undefined;
  // Sin almacenamiento, el token vuelve a la dirección al terminar; solo se pierde si se recarga antes.
  guardarToken(token);
  window.history.replaceState(null, "", pathname);
  return () => {
    if (window.location.pathname !== pathname || window.location.hash) return;
    window.history.replaceState(null, "", `${pathname}#t=${encodeURIComponent(token)}`);
  };
}

/** Guarda el token en la pestaña, p. ej. antes de ir a la pasarela: la dirección de retorno no lo lleva. */
export function guardarToken(token: string): void {
  try {
    sessionStorage.setItem(claveToken(window.location.pathname), token);
  } catch {
    // Navegador sin almacenamiento: al volver, la página pide abrir el enlace del pedido.
  }
}

/** Token guardado en esta pestaña, o cadena vacía. */
export function tokenGuardado(): string {
  try {
    return sessionStorage.getItem(claveToken(window.location.pathname)) ?? "";
  } catch {
    return "";
  }
}
