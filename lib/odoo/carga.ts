/**
 * Carga del catálogo semilla (importado de walisuma.bo) en el Odoo de Walisuma.
 *
 * Idempotente: cada registro creado se anota en `ir.model.data` con el módulo
 * `walisuma_web` (identificadores externos, el mecanismo estándar de Odoo para
 * datos importados), de modo que una segunda ejecución actualiza en lugar de
 * duplicar. Por defecto no escribe nada (simulación); `aplicar: true` escribe.
 *
 * Correspondencia con el modelo de Odoo:
 *   categoría → product.public.category (eCommerce) o product.category
 *   atributo/valor → product.attribute / product.attribute.value
 *   producto → product.template (+ líneas de atributo: Odoo genera las variantes)
 *   precio en USD por variante → ítem de lista de precios (fixed, por variante)
 * Las combinaciones que Odoo genera y que el sitio original no ofrecía, y las
 * variantes con precio 0, se archivan (active = false) para que no se vendan.
 *
 * No modifica las líneas de atributo de un producto existente: hacerlo puede
 * archivar o recrear variantes con historial de ventas. Esos cambios se hacen
 * en Odoo por una persona.
 */
import type { Catalog, Product } from "../commerce/types";

export const MODULO_XMLID = "walisuma_web";

/** Subconjunto de OdooClient que usa la carga (permite probarla sin red). */
export interface ClienteCarga {
  searchRead<T = Record<string, unknown>>(model: string, domain: unknown[], o: { fields: string[]; limit?: number }): Promise<T[]>;
  create(model: string, vals: Record<string, unknown>): Promise<number>;
  write(model: string, ids: number[], vals: Record<string, unknown>): Promise<void>;
}

export interface OpcionesCarga {
  aplicar: boolean;
  categoriaModelo: "product.public.category" | "product.category";
  /** Lista de precios en USD donde se fijan los precios por variante. */
  listaUsdId: number | null;
  /** Multiplica el precio USD para obtener list_price en la moneda de la compañía. */
  factorPrecioLista: number;
  /** Campos opcionales presentes en product.template (dependen de módulos instalados). */
  camposPlantilla: ReadonlySet<string>;
  /** Devuelve la imagen en base64 a partir de su ruta pública (/media/...), o null. */
  leerImagen?: (src: string) => Promise<string | null>;
  registro?: (mensaje: string) => void;
}

type Accion = "crear" | "actualizar" | "archivar";
export interface ResumenCarga {
  aplicado: boolean;
  operaciones: Record<string, Partial<Record<Accion, number>>>;
  advertencias: string[];
}

interface Variante {
  id: number;
  valores: number[];
}

/**
 * En Odoo `create_variant` es propiedad global del atributo; en la semilla un mismo
 * nombre («Color») genera variantes en unos productos y es informativo en otros.
 * Los usos informativos van a un atributo aparte que no genera variantes.
 */
export const nombreAtributoOdoo = (a: { name: string; variant: boolean }) => (a.variant ? a.name : `${a.name} (referencia)`);

const nombreXmlId = (prefijo: string, clave: string) => `${prefijo}_${clave}`.toLowerCase().replace(/[^a-z0-9_]+/g, "_");

/** Texto plano a partir del HTML de WooCommerce (para description_sale). */
export function htmlATexto(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8211;/g, "–")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export async function cargarCatalogo(cliente: ClienteCarga, catalogo: Catalog, op: OpcionesCarga): Promise<ResumenCarga> {
  const resumen: ResumenCarga = { aplicado: op.aplicar, operaciones: {}, advertencias: [] };
  const log = op.registro ?? (() => {});
  let idSimulado = 0;

  const contar = (modelo: string, accion: Accion, n = 1) => {
    const m = (resumen.operaciones[modelo] ??= {});
    m[accion] = (m[accion] ?? 0) + n;
  };

  async function xmlid(nombre: string): Promise<number | null> {
    const r = await cliente.searchRead<{ res_id: number }>("ir.model.data", [["module", "=", MODULO_XMLID], ["name", "=", nombre]], {
      fields: ["res_id"],
      limit: 1,
    });
    return r[0]?.res_id ?? null;
  }

  /** Crea o actualiza el registro identificado por `nombre`; devuelve su id (negativo en simulación). */
  async function asegurar(modelo: string, nombre: string, valsCrear: Record<string, unknown>, valsActualizar = valsCrear) {
    const existente = await xmlid(nombre);
    if (existente) {
      contar(modelo, "actualizar");
      if (op.aplicar && Object.keys(valsActualizar).length) await cliente.write(modelo, [existente], valsActualizar);
      return { id: existente, nuevo: false };
    }
    contar(modelo, "crear");
    if (!op.aplicar) return { id: --idSimulado, nuevo: true };
    const id = await cliente.create(modelo, valsCrear);
    await cliente.create("ir.model.data", { module: MODULO_XMLID, name: nombre, model: modelo, res_id: id, noupdate: true });
    return { id, nuevo: true };
  }

  // 1. Categorías (padres antes que hijas).
  const idCategoria = new Map<string, number>();
  const pendientes = [...catalogo.categories];
  while (pendientes.length) {
    const i = pendientes.findIndex((c) => !c.parentSlug || idCategoria.has(c.parentSlug));
    if (i < 0) {
      resumen.advertencias.push(`Categorías con padre inexistente: ${pendientes.map((c) => c.slug).join(", ")}`);
      break;
    }
    const [c] = pendientes.splice(i, 1);
    const vals = { name: c.name, parent_id: c.parentSlug ? idCategoria.get(c.parentSlug) : false };
    idCategoria.set(c.slug, (await asegurar(op.categoriaModelo, nombreXmlId("categoria", c.slug), vals)).id);
  }
  log(`Categorías: ${idCategoria.size}`);

  // 2. Atributos y valores.
  const idAtributo = new Map<string, number>();
  const idValor = new Map<string, number>(); // "atributo|slugValor" → id
  for (const p of catalogo.products) {
    for (const atributo of p.attributes) {
      const a = { ...atributo, name: nombreAtributoOdoo(atributo) };
      if (!idAtributo.has(a.name)) {
        // Un atributo informativo (variant: false) no genera variantes en Odoo.
        const modo = a.variant ? "always" : "no_variant";
        const { id } = await asegurar("product.attribute", nombreXmlId("atributo", a.name), { name: a.name, create_variant: modo }, {});
        idAtributo.set(a.name, id);
      }
      for (const v of a.values) {
        const clave = `${a.name}|${v.slug}`;
        if (idValor.has(clave)) continue;
        const vals = { name: v.name, attribute_id: idAtributo.get(a.name) };
        idValor.set(clave, (await asegurar("product.attribute.value", nombreXmlId(`valor_${a.name}`, v.slug), vals, {})).id);
      }
    }
  }
  log(`Atributos: ${idAtributo.size}, valores: ${idValor.size}`);

  // 3. Productos, variantes y precios.
  for (const p of catalogo.products) {
    const vals: Record<string, unknown> = {
      name: p.name,
      sale_ok: true,
      type: "consu",
      list_price: Math.round(p.price * op.factorPrecioLista * 100) / 100,
      description_sale: htmlATexto(p.shortDescription || p.description).slice(0, 2000),
    };
    const cats = p.categorySlugs.map((s) => idCategoria.get(s)).filter((x): x is number => x !== undefined);
    if (op.categoriaModelo === "product.public.category") {
      if (op.camposPlantilla.has("public_categ_ids")) vals.public_categ_ids = [[6, 0, cats]];
    } else if (cats[0]) {
      vals.categ_id = cats[0];
    }
    if (op.camposPlantilla.has("is_published")) vals.is_published = p.inStock;
    if (p.attributes.length === 0) vals.default_code = `WS-${p.id}`;
    if (op.leerImagen && p.images[0]) {
      const b64 = await op.leerImagen(p.images[0].src);
      if (b64) vals.image_1920 = b64;
      else resumen.advertencias.push(`${p.slug}: no se pudo leer la imagen ${p.images[0].src}`);
    }
    const valsCrear = {
      ...vals,
      attribute_line_ids: p.attributes.map((atributo) => {
        const nombre = nombreAtributoOdoo(atributo);
        const valores = atributo.values.map((v) => idValor.get(`${nombre}|${v.slug}`));
        return [0, 0, { attribute_id: idAtributo.get(nombre), value_ids: [[6, 0, valores]] }];
      }),
    };
    const { id: tmplId, nuevo } = await asegurar("product.template", nombreXmlId("producto", p.id), valsCrear, vals);
    await variantesYPrecios(p, tmplId, nuevo);
  }

  async function variantesYPrecios(p: Product, tmplId: number, nuevo: boolean) {
    if (tmplId < 0) {
      // Simulación de un producto nuevo: Odoo generaría el producto cartesiano de valores.
      const combinaciones = p.attributes.filter((a) => a.variant).reduce((n, a) => n * a.values.length, 1);
      const ofrecidas = p.variants.filter((v) => v.purchasable).length || 1;
      contar("product.product", "archivar", Math.max(0, combinaciones - ofrecidas));
      if (op.listaUsdId) contar("product.pricelist.item", "crear", ofrecidas);
      return;
    }
    const odoo = await cliente.searchRead<{ id: number; product_template_attribute_value_ids: number[] }>(
      "product.product",
      [["product_tmpl_id", "=", tmplId]],
      { fields: ["product_template_attribute_value_ids"] },
    );
    const ptavIds = odoo.flatMap((v) => v.product_template_attribute_value_ids);
    const ptav = ptavIds.length
      ? await cliente.searchRead<{ id: number; product_attribute_value_id: [number, string] | number }>(
          "product.template.attribute.value",
          [["id", "in", ptavIds]],
          { fields: ["product_attribute_value_id"] },
        )
      : [];
    const valorDePtav = new Map(ptav.map((x) => [x.id, Array.isArray(x.product_attribute_value_id) ? x.product_attribute_value_id[0] : x.product_attribute_value_id]));
    const variantes: Variante[] = odoo.map((v) => ({ id: v.id, valores: v.product_template_attribute_value_ids.map((i) => valorDePtav.get(i)!).filter(Boolean) }));

    const usadas = new Set<number>();
    const semilla = p.variants.length ? p.variants : [{ id: p.id, sku: "", attributes: {}, price: p.price, purchasable: p.inStock }];
    for (const sv of semilla) {
      // null en un atributo de la semilla = «cualquier valor» (comodín de WooCommerce).
      const requeridos = Object.entries(sv.attributes)
        .filter(([, slug]) => slug !== null)
        .map(([nombre, slug]) => idValor.get(`${nombre}|${slug}`));
      const coincidentes = variantes.filter((v) => requeridos.every((r) => r !== undefined && v.valores.includes(r)));
      if (!coincidentes.length) {
        resumen.advertencias.push(`${p.slug}: la variante ${sv.id} no tiene equivalente en Odoo`);
        continue;
      }
      for (const v of coincidentes) {
        if (!sv.purchasable || sv.price <= 0) continue;
        usadas.add(v.id);
        if (coincidentes.length === 1 && semilla.length > 1 && op.aplicar) await cliente.write("product.product", [v.id], { default_code: sv.sku || `WS-${sv.id}` });
        if (op.listaUsdId) {
          const item = { pricelist_id: op.listaUsdId, applied_on: "0_product_variant", product_id: v.id, product_tmpl_id: tmplId, compute_price: "fixed", fixed_price: sv.price, min_quantity: 0 };
          await asegurar("product.pricelist.item", nombreXmlId("precio", `${sv.id}_${v.id}`), item, { fixed_price: sv.price });
        }
      }
      if (!sv.purchasable || sv.price <= 0) resumen.advertencias.push(`${p.slug}: variante ${sv.id} con precio 0 o no comprable; se archiva`);
    }
    // Solo se archiva al crear: en productos existentes una persona pudo reactivar variantes a propósito.
    const sobrantes = nuevo ? variantes.filter((v) => !usadas.has(v.id)) : [];
    if (sobrantes.length) {
      contar("product.product", "archivar", sobrantes.length);
      if (op.aplicar) await cliente.write("product.product", sobrantes.map((v) => v.id), { active: false });
    }
  }

  if (!op.listaUsdId) resumen.advertencias.push("Sin lista de precios en USD (ODOO_PRICELIST_ID): los precios por variante no se fijaron");
  return resumen;
}
