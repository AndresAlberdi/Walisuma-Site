import { connection } from "next/server";

/**
 * Sonda de vida para Cloud Run y para la verificación posdespliegue del pipeline.
 * No consulta Odoo: una caída del ERP no debe reciclar instancias sanas del sitio.
 */
export async function GET() {
  await connection();
  return Response.json(
    { status: "ok", revision: process.env.K_REVISION ?? "local", commit: process.env.APP_VERSION ?? "desconocido" },
    { headers: { "cache-control": "no-store" } },
  );
}
