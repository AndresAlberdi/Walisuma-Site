#!/usr/bin/env node
/**
 * Carga el catálogo semilla (data/seed/catalog.json) en Odoo.
 * Versión: 1.0 | Fecha: 2026-12-15
 *
 * Uso (Node >= 22.18, que ejecuta TypeScript sin compilar):
 *   npm run cargar:odoo                 # simulación: solo lee Odoo e informa
 *   npm run cargar:odoo -- --aplicar    # escribe en Odoo
 *   npm run cargar:odoo -- --sin-imagenes --catalogo ruta/catalogo.json
 *
 * Lee las mismas variables que el sitio (ODOO_URL, ODOO_DB, ODOO_API_KEY,
 * ODOO_PROTOCOL, ODOO_LOGIN, ODOO_COMPANY_ID, ODOO_PRICELIST_ID,
 * ODOO_CATEGORY_MODEL). La clave no se pasa por argumentos (quedaría en el
 * historial del shell): expórtela en la sesión o use un archivo .env.local
 * con `node --env-file=.env.local`.
 *
 * Requisitos en Odoo: módulos sale (y website_sale para categorías de eCommerce
 * y publicación), monedas USD y BOB activas con tasa, una lista de precios en
 * USD (su id en ODOO_PRICELIST_ID) y un usuario con permisos de gestor de ventas
 * e inventario. Detalle: docs/INTEGRACION-ODOO.md.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { cargarCatalogo } from "../lib/odoo/carga.ts";
import { OdooClient } from "../lib/odoo/client.ts";
import type { Catalog } from "../lib/commerce/types.ts";

const raiz = path.resolve(import.meta.dirname, "..");
const { values: args } = parseArgs({
  options: {
    aplicar: { type: "boolean", default: false },
    "sin-imagenes": { type: "boolean", default: false },
    catalogo: { type: "string", default: path.join(raiz, "data/seed/catalog.json") },
  },
});

function requerida(nombre: string): string {
  const v = process.env[nombre];
  if (!v) {
    console.error(`Falta la variable ${nombre}. Consulte docs/INTEGRACION-ODOO.md.`);
    process.exit(2);
  }
  return v;
}

const protocolo = (process.env.ODOO_PROTOCOL ?? "json2") as "json2" | "jsonrpc";
const categoriaModelo = (process.env.ODOO_CATEGORY_MODEL ?? "product.category") as "product.category" | "product.public.category";
const cliente = new OdooClient({
  url: requerida("ODOO_URL"),
  db: requerida("ODOO_DB"),
  apiKey: requerida("ODOO_API_KEY"),
  protocol: protocolo,
  login: protocolo === "jsonrpc" ? requerida("ODOO_LOGIN") : process.env.ODOO_LOGIN,
  timeoutMs: 60000,
  context: { lang: "es_BO", ...(process.env.ODOO_COMPANY_ID ? { allowed_company_ids: [Number(process.env.ODOO_COMPANY_ID)] } : {}) },
});

// Moneda de la compañía y factor USD → moneda de la compañía (para list_price).
const companias = await cliente.searchRead<{ id: number; currency_id: [number, string] }>(
  "res.company",
  process.env.ODOO_COMPANY_ID ? [["id", "=", Number(process.env.ODOO_COMPANY_ID)]] : [],
  { fields: ["currency_id"], limit: 1 },
);
if (!companias[0]) throw new Error("No se encontró la compañía en Odoo (revise ODOO_COMPANY_ID)");
const monedaCompania = companias[0].currency_id[1];
const monedas = await cliente.searchRead<{ name: string; rate: number }>("res.currency", [["name", "in", ["USD", monedaCompania]]], {
  fields: ["name", "rate"],
});
const tasa = (n: string) => monedas.find((m) => m.name === n)?.rate ?? 0;
if (monedaCompania !== "USD" && (tasa("USD") <= 0 || tasa(monedaCompania) <= 0)) {
  throw new Error(`Active la moneda USD en Odoo y cargue su tasa respecto de ${monedaCompania}`);
}
const factorPrecioLista = monedaCompania === "USD" ? 1 : tasa(monedaCompania) / tasa("USD");

const listaUsdId = process.env.ODOO_PRICELIST_ID ? Number(process.env.ODOO_PRICELIST_ID) : null;
if (listaUsdId) {
  const [lista] = await cliente.searchRead<{ currency_id: [number, string] }>("product.pricelist", [["id", "=", listaUsdId]], { fields: ["currency_id"] });
  if (!lista) throw new Error(`No existe la lista de precios ${listaUsdId}`);
  if (lista.currency_id[1] !== "USD") throw new Error(`La lista de precios ${listaUsdId} está en ${lista.currency_id[1]}; debe estar en USD`);
}

const campos = await cliente.call<Record<string, unknown>>("product.template", "fields_get", { kwargs: { attributes: ["type"] } });
const camposPlantilla = new Set(["public_categ_ids", "is_published"].filter((c) => c in campos));
if (categoriaModelo === "product.public.category" && !camposPlantilla.has("public_categ_ids")) {
  throw new Error("ODOO_CATEGORY_MODEL=product.public.category requiere el módulo website_sale");
}

const catalogo = JSON.parse(await readFile(args.catalogo!, "utf8")) as Catalog;
const publico = path.join(raiz, "public");
const leerImagen = async (src: string) => {
  const ruta = path.resolve(publico, "." + src);
  if (!ruta.startsWith(publico + path.sep)) return null; // solo archivos de public/
  try {
    return (await readFile(ruta)).toString("base64");
  } catch {
    return null;
  }
};

console.log(`Odoo ${process.env.ODOO_URL} (${protocolo}) · compañía en ${monedaCompania}, list_price = USD × ${factorPrecioLista.toFixed(4)}`);
console.log(`Catálogo: ${catalogo.products.length} productos, ${catalogo.categories.length} categorías → ${categoriaModelo}`);
console.log(args.aplicar ? "MODO APLICAR: se escribirá en Odoo." : "Simulación (sin escrituras). Use --aplicar para escribir.");

const resumen = await cargarCatalogo(cliente, catalogo, {
  aplicar: args.aplicar!,
  categoriaModelo,
  listaUsdId,
  factorPrecioLista,
  camposPlantilla,
  leerImagen: args["sin-imagenes"] ? undefined : leerImagen,
  registro: (m) => console.log("  " + m),
});

console.log("\nOperaciones" + (resumen.aplicado ? "" : " (estimadas)") + ":");
for (const [modelo, ops] of Object.entries(resumen.operaciones)) {
  console.log(`  ${modelo.padEnd(34)} ${Object.entries(ops).map(([a, n]) => `${a}: ${n}`).join(", ")}`);
}
if (resumen.advertencias.length) {
  console.log(`\nAdvertencias (${resumen.advertencias.length}):`);
  for (const a of resumen.advertencias) console.log("  - " + a);
}
