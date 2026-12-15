import { z } from "zod";
import { getCommerce } from "@/lib/commerce";
import { error, json, leerJson, limitar, manejar, mismoOrigen, validar } from "@/lib/http";

const esquema = z.object({
  name: z.string().trim().min(3).max(120),
  email: z.email().max(160),
  phone: z.string().trim().max(30).optional(),
  subject: z.string().trim().min(3).max(120),
  message: z.string().trim().min(10).max(2000),
  website: z.string().max(0).optional(), // campo trampa: debe llegar vacío
});

/** Registra el contacto como oportunidad (crm.lead) en Odoo. */
export const POST = manejar(async (req: Request) => {
  if (!mismoOrigen(req)) return error("Origen no permitido", 403);
  if (!limitar(req, "contacto", 5, 10 * 60_000)) return error("Demasiados mensajes. Intente más tarde.", 429);
  const crudo = (await leerJson(req)) as Record<string, unknown>;
  if (typeof crudo?.website === "string" && crudo.website.length > 0) return json({ ok: true }); // bot: se descarta en silencio
  const d = await validar(esquema, crudo);
  await getCommerce().createLead({ name: d.name, email: d.email, phone: d.phone, subject: d.subject, message: d.message });
  return json({ ok: true }, 201);
});
