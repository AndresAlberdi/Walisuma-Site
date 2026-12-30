import { z } from "zod";
import { catalogoCacheado, tasaCacheada } from "@/lib/commerce";
import { cotizar } from "@/lib/commerce/catalog";
import { esquemaItems } from "@/lib/checkout/servicio";
import { getConfig } from "@/lib/config";
import { error, json, leerJson, limitar, manejar, mismoOrigen, validar } from "@/lib/http";

const esquema = z.object({ items: esquemaItems.or(z.array(z.never()).length(0)), shippingId: z.string().max(40).optional() });

/** Cotiza el carrito con precios del servidor y devuelve métodos de envío y tasa referencial. */
export const POST = manejar(async (req: Request) => {
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  if (!limitar(req, "cotizar", 120, 60_000)) return error("Demasiadas solicitudes", 429);
  const { items, shippingId } = await validar(esquema, await leerJson(req));
  const c = getConfig();
  const envio = c.SHIPPING_METHODS.find((s) => s.id === shippingId) ?? null;
  const [catalogo, tasa] = await Promise.all([catalogoCacheado(), tasaCacheada()]);
  return json({
    quote: cotizar(catalogo, items, envio),
    shippingMethods: c.SHIPPING_METHODS,
    rate: { usdToBob: tasa.usdToBob, source: tasa.source, effectiveDate: tasa.effectiveDate, stale: tasa.stale },
  });
});
