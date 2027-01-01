import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { CABECERA_ANTI_BOT, type AccionAntiBot } from "../anti-bot";
import { ErrorNegocio } from "../checkout/servicio";
import { getConfig } from "../config";
import { registrar } from "../http";
import { permitir } from "./rate-limit";

/**
 * Verificación de Cloudflare Turnstile en el servidor (D6, docs/HOSTING-WALISUMA.md §6.3).
 * Sin claves configuradas no exige nada. Con claves falla cerrada: sin un token válido no se
 * crea la orden ni el QR, aunque Cloudflare no responda.
 */
const URL_VERIFICACION = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const LARGO_MAXIMO = 2048;
const TIEMPO_MS = 4000;
const INTENTOS = 2;
const VIDA_TOKEN_MS = 5 * 60_000;

/** Claves públicas de prueba de Cloudflare: aprueban o rechazan siempre. */
export const esClaveDePrueba = (clave: string) => /^[123]x0{10,}[A-F]{2}$/.test(clave);

const RECHAZO = "No pudimos confirmar que no es un robot. Complete la verificación e intente nuevamente.";
const SIN_SERVICIO = "La verificación de seguridad no está disponible en este momento. Intente nuevamente en unos minutos.";

interface Respuesta {
  success?: boolean;
  action?: string;
  "error-codes"?: string[];
}

/**
 * Comprobación barata, para hacer antes del límite por IP: quien no trae token no gasta el cupo
 * de las demás personas que comparten su dirección. Devuelve el token, o null si está apagado.
 */
export function exigirTokenAntiBot(req: Request): string | null {
  if (!getConfig().TURNSTILE_SECRET_KEY) return null;
  const token = req.headers.get(CABECERA_ANTI_BOT) ?? "";
  if (!token || token.length > LARGO_MAXIMO) throw new ErrorNegocio(RECHAZO, 403);
  return token;
}

/** Lanza ErrorNegocio si la solicitud no trae un token de Turnstile válido para `accion`. */
export async function exigirAntiBot(req: Request, accion: AccionAntiBot): Promise<void> {
  const { TURNSTILE_SECRET_KEY: secreto, APP_ENV } = getConfig();
  const token = exigirTokenAntiBot(req);
  if (!secreto || token === null) {
    if (APP_ENV === "production") registrar("WARNING", "Anti-bot desactivado en producción", { accion });
    return;
  }
  // Cloudflare detecta la reutilización con retraso: dos solicitudes simultáneas con el mismo token
  // podrían pasar ambas. Se anota (solo su huella) antes de consultar. Las claves de prueba
  // entregan siempre el mismo token.
  const huella = createHash("sha256").update(token).digest("base64url");
  if (!esClaveDePrueba(secreto) && !permitir(`turnstile:${huella}`, 1, VIDA_TOKEN_MS, Date.now(), "tokens")) throw new ErrorNegocio(RECHAZO, 403);

  const r = await consultar(secreto, token);
  const codigos = r?.["error-codes"] ?? [];
  if (!r || codigos.some((c) => c === "invalid-input-secret" || c === "missing-input-secret")) {
    registrar("ERROR", "Anti-bot sin servicio", { accion, codigos });
    throw new ErrorNegocio(SIN_SERVICIO, 503);
  }
  // Las claves de prueba no devuelven la acción; con claves reales debe ser la de esta API.
  const accionValida = r.action === accion || esClaveDePrueba(secreto);
  if (r.success !== true || !accionValida) {
    registrar("WARNING", "Anti-bot rechazó la solicitud", { accion, codigos, accionRecibida: r.action?.slice(0, 32) });
    throw new ErrorNegocio(RECHAZO, 403);
  }
}

/** Consulta a Cloudflare, con un reintento seguro (misma idempotency_key). `null`: sin respuesta útil. */
async function consultar(secreto: string, token: string): Promise<Respuesta | null> {
  const cuerpo = JSON.stringify({ secret: secreto, response: token, idempotency_key: randomUUID() });
  for (let i = 0; i < INTENTOS; i++) {
    try {
      const r = await fetch(URL_VERIFICACION, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: cuerpo,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(TIEMPO_MS),
      });
      const j: unknown = await r.json();
      if (r.status < 500 && j && typeof j === "object" && "success" in j) {
        const respuesta = j as Respuesta;
        if (!respuesta["error-codes"]?.includes("internal-error")) return respuesta;
      }
    } catch {
      // Red, tiempo agotado o respuesta que no es JSON: se reintenta y, si persiste, falla cerrada.
    }
  }
  return null;
}
