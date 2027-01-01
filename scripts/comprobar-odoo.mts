#!/usr/bin/env node
/**
 * Comprueba, solo leyendo, que el Odoo real sirve para el sitio: permisos del usuario
 * `web@`, correo normalizado de las fichas y notas de los pedidos.
 * Versión: 1.0 | Fecha: 2027-01-01
 *
 * Uso (Node >= 22.18), siempre con la clave del usuario del sitio, no la del administrador:
 *   node scripts/comprobar-odoo.mts
 *   node scripts/comprobar-odoo.mts --pedido-de-otro S00012   # pedido asignado a otro vendedor
 *
 * No crea, modifica, confirma ni anula nada: el cliente rechaza todo método que no sea de
 * lectura (lib/odoo/comprobacion.ts). Con jsonrpc, Odoo registra el acceso del usuario, igual
 * que con el sitio. Conectarse a un Odoo real requiere la autorización
 * de Andres. Variables: las del sitio (ODOO_URL, ODOO_DB, ODOO_API_KEY, ODOO_PROTOCOL,
 * ODOO_LOGIN, ODOO_COMPANY_ID, ODOO_LEAD_MODEL). Detalle: docs/INTEGRACION-ODOO.md §8.1.
 *
 * Salida: 0 todo bien · 1 algo falla o quedó sin comprobar · 2 configuración incompleta.
 */
import { parseArgs } from "node:util";
import { comprobarOdoo, OdooSoloLectura, type Resultado } from "../lib/odoo/comprobacion.ts";

const { values: args } = parseArgs({ options: { "pedido-de-otro": { type: "string" } } });

function salir(mensaje: string): never {
  console.error(mensaje);
  process.exit(2);
}
const requerida = (nombre: string) => process.env[nombre] || salir(`Falta la variable ${nombre}. Consulte docs/INTEGRACION-ODOO.md.`);

const url = requerida("ODOO_URL");
if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) salir("ODOO_URL debe ser HTTPS: la clave viaja en cada solicitud.");
const protocolo = process.env.ODOO_PROTOCOL ?? "json2";
if (protocolo !== "json2" && protocolo !== "jsonrpc") salir("ODOO_PROTOCOL debe ser json2 o jsonrpc.");

const odoo = new OdooSoloLectura({
  url,
  db: requerida("ODOO_DB"),
  apiKey: requerida("ODOO_API_KEY"),
  protocol: protocolo,
  login: protocolo === "jsonrpc" ? requerida("ODOO_LOGIN") : undefined,
  timeoutMs: 60000,
  context: { lang: "es_BO", ...(process.env.ODOO_COMPANY_ID ? { allowed_company_ids: [Number(process.env.ODOO_COMPANY_ID)] } : {}) },
});

const ETIQUETA: Record<Resultado, string> = { bien: "BIEN         ", falla: "FALLA        ", sin_comprobar: "SIN COMPROBAR" };

console.log("Comprobación de Odoo (solo lectura)\n");
const lista = await comprobarOdoo(odoo, {
  modeloContacto: process.env.ODOO_LEAD_MODEL ?? "crm.lead",
  pedidoDeOtroVendedor: args["pedido-de-otro"],
});
for (const c of lista) console.log(`${ETIQUETA[c.resultado]}  ${c.titulo}\n               ${c.detalle}`);

const total = (r: Resultado) => lista.filter((c) => c.resultado === r).length;
console.log(`\nBien: ${total("bien")} · Falla: ${total("falla")} · Sin comprobar: ${total("sin_comprobar")}`);
process.exitCode = total("bien") === lista.length ? 0 : 1;
