import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import { getConfig } from "../config";
import { OdooCommerceProvider } from "../odoo/provider";
import { completarImagenesCategoria } from "./catalog";
import { SeedCommerceProvider } from "./seed-provider";
import type { Catalog, CommerceProvider } from "./types";

export const ETIQUETA_CATALOGO = "catalogo";

let instancia: CommerceProvider | null = null;

export function getCommerce(): CommerceProvider {
  if (instancia) return instancia;
  const c = getConfig();
  instancia = c.COMMERCE_PROVIDER === "odoo" ? new OdooCommerceProvider(c) : new SeedCommerceProvider(c);
  return instancia;
}

/**
 * Catálogo en caché del servidor (5 min de revalidación en segundo plano, 1 h máximo).
 * Invalidación inmediata: POST /api/revalidar (por ejemplo, desde una acción automática de Odoo).
 */
export async function catalogoCacheado(): Promise<Catalog> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  cacheTag(ETIQUETA_CATALOGO);
  return completarImagenesCategoria(await getCommerce().loadCatalog());
}

/**
 * Para componentes de servidor: difiere a tiempo de solicitud, de modo que el HTML
 * prerenderizado en `next build` nunca contenga datos del origen de la compilación.
 */
export async function obtenerCatalogo(): Promise<Catalog> {
  await connection();
  return catalogoCacheado();
}

/** Tipo de cambio USD→BOB en caché (10 min); para mostrar montos referenciales. */
export async function tasaCacheada() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 600, expire: 3600 });
  cacheTag("tasa");
  return getCommerce().getExchangeRate();
}
