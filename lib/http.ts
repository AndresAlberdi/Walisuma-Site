import "server-only";
import { z } from "zod";
import { ErrorNegocio } from "./checkout/servicio";
import { getConfig } from "./config";
import { OdooError } from "./odoo/client";
import { ipCliente, permitir } from "./security/rate-limit";

const SIN_CACHE = { "cache-control": "no-store" };

export const json = (datos: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(datos, { status, headers: { ...SIN_CACHE, ...extra } });

export const error = (mensaje: string, status: number, extra: Record<string, unknown> = {}) =>
  json({ error: mensaje, ...extra }, status);

/** Registro estructurado compatible con Cloud Logging. */
export function registrar(severity: "INFO" | "WARNING" | "ERROR", message: string, datos: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ severity, message, ...datos }));
}

/** Lee un cuerpo JSON con límite de tamaño. */
export async function leerJson(req: Request, maxBytes = 32_768): Promise<unknown> {
  const texto = await leerTexto(req, maxBytes);
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErrorNegocio("Cuerpo JSON inválido");
  }
}

export async function leerTexto(req: Request, maxBytes = 65_536): Promise<string> {
  const declarado = Number(req.headers.get("content-length") ?? 0);
  if (declarado > maxBytes) throw new ErrorNegocio("Solicitud demasiado grande", 413);
  const texto = await req.text();
  if (Buffer.byteLength(texto) > maxBytes) throw new ErrorNegocio("Solicitud demasiado grande", 413);
  return texto;
}

/**
 * Defensa CSRF complementaria: las API de navegador solo aceptan solicitudes del mismo
 * origen (las cabeceras JSON ya fuerzan preflight CORS en solicitudes entre sitios).
 * No usa X-Forwarded-Host, que cualquiera puede enviar: detrás de un proxy que cambia Host
 * (Firebase Hosting), el dominio público debe ser el de SITE_URL.
 */
export function mismoOrigen(req: Request): boolean {
  const origen = req.headers.get("origin");
  if (!origen) return req.headers.get("sec-fetch-site") !== "cross-site";
  try {
    const o = new URL(origen);
    return o.host === req.headers.get("host") || o.origin === new URL(getConfig().SITE_URL).origin;
  } catch {
    return false;
  }
}

export function limitar(req: Request, ambito: string, maximo: number, ventanaMs: number): boolean {
  return permitir(`${ambito}:${ipCliente(req.headers, getConfig().TRUSTED_PROXY_HOPS)}`, maximo, ventanaMs);
}

export async function validar<T>(esquema: z.ZodType<T>, datos: unknown): Promise<T> {
  const r = esquema.safeParse(datos);
  if (!r.success) {
    throw new ErrorNegocio("Datos inválidos", 422, r.error.issues.map((i) => ({ campo: i.path.join("."), mensaje: i.message })));
  }
  return r.data;
}

/** Envuelve un manejador: traduce errores conocidos y oculta los internos. */
export function manejar<A extends unknown[]>(fn: (...a: A) => Promise<Response>) {
  return async (...a: A): Promise<Response> => {
    try {
      return await fn(...a);
    } catch (e) {
      if (e instanceof ErrorNegocio) return error(e.message, e.status, e.detalles ? { detalles: e.detalles } : {});
      if (e instanceof OdooError) {
        registrar("ERROR", "Falla de integración con Odoo", { error: e.message, status: e.status, odoo: e.odooName });
        return error("El sistema de pedidos no está disponible en este momento. Intente nuevamente.", 503);
      }
      registrar("ERROR", "Error no controlado en API", { error: (e as Error).message, stack: (e as Error).stack });
      return error("Error interno", 500);
    }
  };
}
