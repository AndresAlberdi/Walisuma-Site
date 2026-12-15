import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { ETIQUETA_CATALOGO } from "@/lib/commerce";
import { getConfig } from "@/lib/config";
import { error, json, manejar } from "@/lib/http";

/**
 * Invalida la caché del catálogo y del tipo de cambio. Pensado para una acción
 * automática de Odoo (al modificar productos o tasas): Authorization: Bearer <REVALIDATE_SECRET>.
 */
export const POST = manejar(async (req: Request) => {
  const secreto = getConfig().REVALIDATE_SECRET;
  if (!secreto) return error("No disponible", 404);
  const recibido = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
  const esperado = Buffer.from(secreto);
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) return error("No autorizado", 401);
  revalidateTag(ETIQUETA_CATALOGO, "max");
  revalidateTag("tasa", "max");
  return json({ ok: true, revalidated: [ETIQUETA_CATALOGO, "tasa"] });
});
