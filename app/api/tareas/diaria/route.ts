import { dependencias } from "@/lib/checkout";
import { getCommerce } from "@/lib/commerce";
import { getConfig } from "@/lib/config";
import { error, json, limitar, manejar, registrar } from "@/lib/http";
import { getTarjeta } from "@/lib/payments";
import { tokenDeGoogleValido } from "@/lib/security/oidc-google";
import { conciliarTarjeta } from "@/lib/tareas/conciliacion";
import { ejecutarTareaDiaria } from "@/lib/tareas/diaria";
import { limpiarPedidos } from "@/lib/tareas/limpieza";

/**
 * Tarea diaria del sitio. La llama Cloud Scheduler con un token OIDC de Google; no existe mientras no
 * se configuren la audiencia y la cuenta. Con 5xx, Scheduler reintenta.
 */
export const POST = manejar(async (req: Request) => {
  const { TAREAS_AUDIENCIA: audiencia, TAREAS_CUENTA: cuenta, VIGILANTE_URL: vigilante, LIMPIEZA_PEDIDOS: limpieza } = getConfig();
  if (!audiencia || !cuenta) return error("No disponible", 404);
  const token = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return error("No autorizado", 401);
  // Con las claves de Google caídas, cada verificación vuelve a pedirlas.
  if (!limitar(req, "tareas", 30, 60_000)) return error("Demasiadas solicitudes", 429);
  let valido: boolean;
  try {
    valido = await tokenDeGoogleValido(token, { audiencia, cuenta });
  } catch (e) {
    registrar("ERROR", "No se pudieron leer las claves de Google", { error: (e as Error).message });
    return error("No disponible en este momento", 503);
  }
  if (!valido) {
    registrar("WARNING", "Tarea diaria rechazada: token no válido");
    return error("No autorizado", 401);
  }
  const tarjeta = getTarjeta()?.proveedor;
  const conciliar = tarjeta ? (restante: () => number) => conciliarTarjeta(dependencias(), tarjeta, restante) : undefined;
  const limpiar = limpieza ? (restante: () => number) => limpiarPedidos(dependencias(), restante) : undefined;
  return (await ejecutarTareaDiaria(getCommerce(), vigilante, limpiar, conciliar)) ? json({ ok: true }) : error("La tarea no terminó", 503);
});
