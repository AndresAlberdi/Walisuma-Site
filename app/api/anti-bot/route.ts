import { connection } from "next/server";
import { getConfig } from "@/lib/config";
import { json, manejar } from "@/lib/http";

const responder = manejar(async () => json({ siteKey: getConfig().TURNSTILE_SITE_KEY ?? null }));

/** Clave pública de Turnstile, o null si está apagado. Se lee al atender: la imagen es la misma en todos los ambientes. */
export async function GET() {
  await connection();
  return responder();
}
