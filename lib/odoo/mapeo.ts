import { redondear2, slugify, slugsUnicos } from "../commerce/catalog";
import type { Catalog, Category, Order, OrderStatus, Product, ProductAttribute, Variant } from "../commerce/types";

/**
 * Transformaciones puras de registros de Odoo al modelo de dominio del sitio.
 * Separadas del proveedor para probarlas sin red.
 */

export type M2O = [number, string] | false;

export interface CategoriaOdoo {
  id: number;
  name: string;
  parent_id: M2O;
}

export interface PlantillaOdoo {
  id: number;
  name: string;
  description_sale: string | false;
  list_price: number;
  currency_id: M2O;
  categ_id?: M2O;
  public_categ_ids?: number[];
  product_variant_ids: number[];
  default_code?: string | false;
  write_date: string;
  qty_available?: number;
  product_template_image_ids?: number[];
}

export interface VarianteOdoo {
  id: number;
  product_tmpl_id: M2O;
  default_code: string | false;
  lst_price: number;
  product_template_attribute_value_ids: number[];
  qty_available?: number;
}

export interface ValorAtributoOdoo {
  id: number;
  name: string;
  attribute_id: M2O;
  product_tmpl_id: M2O;
}

export interface ItemListaPrecios {
  applied_on: string;
  product_tmpl_id: M2O;
  product_id: M2O;
  fixed_price: number;
  min_quantity: number;
  date_start: string | false;
  date_end: string | false;
}

export interface MonedaOdoo {
  id?: number;
  name: string;
  rate: number;
}

export interface OpcionesMapeo {
  /** Moneda de las listas de precio base (moneda de la compañía). */
  monedas: MonedaOdoo[];
  /** Moneda de la lista de precios configurada, si existe (p. ej. USD). */
  monedaListaPrecios?: string;
  itemsListaPrecios?: ItemListaPrecios[];
  controlarStock: boolean;
  categoriasPublicas: boolean;
  imagenesExtra?: Record<number, number[]>;
  imagenCategoria: (c: CategoriaOdoo, slug: string) => string | null;
  ahora?: Date;
}

const nombreM2O = (v: M2O | undefined) => (v ? v[1] : "");
const idM2O = (v: M2O | undefined) => (v ? v[0] : 0);

/** Versión corta para URLs de imagen inmutables a partir de write_date. */
export const versionImagen = (writeDate: string) => writeDate.replace(/\D/g, "").slice(0, 14) || "0";

export const urlImagenOdoo = (modelo: string, id: number, version: string) =>
  `/api/media/odoo/${modelo}/${id}/${version}/`;

const escaparHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** description_sale es texto plano: se convierte en párrafos HTML escapados. */
export function textoAHtml(texto: string | false): string {
  if (!texto) return "";
  return texto
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escaparHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Factor para convertir un monto de la moneda `desde` a USD usando las tasas de Odoo,
 * que expresan unidades de cada moneda por 1 unidad de la moneda de la compañía.
 */
export function factorAUsd(monedas: MonedaOdoo[], desde: string): number {
  if (desde === "USD") return 1;
  const usd = monedas.find((m) => m.name === "USD");
  const origen = monedas.find((m) => m.name === desde);
  if (!usd || !origen || usd.rate <= 0 || origen.rate <= 0) {
    throw new Error(`No hay tasas en Odoo para convertir ${desde} a USD (active la moneda USD y cargue su tasa)`);
  }
  return usd.rate / origen.rate;
}

/** Bolivianos por 1 USD según las tasas de Odoo. */
export function tasaUsdBob(monedas: MonedaOdoo[]): number {
  const usd = monedas.find((m) => m.name === "USD");
  const bob = monedas.find((m) => m.name === "BOB");
  if (!usd || !bob || usd.rate <= 0 || bob.rate <= 0) {
    throw new Error("No hay tasas USD y BOB en Odoo (active ambas monedas y cargue la tasa del día)");
  }
  return bob.rate / usd.rate;
}

function itemVigente(i: ItemListaPrecios, ahora: Date) {
  if (i.min_quantity > 1) return false;
  if (i.date_start && new Date(i.date_start.replace(" ", "T") + "Z") > ahora) return false;
  if (i.date_end && new Date(i.date_end.replace(" ", "T") + "Z") < ahora) return false;
  return true;
}

export function mapearCatalogo(
  categorias: CategoriaOdoo[],
  plantillas: PlantillaOdoo[],
  variantes: VarianteOdoo[],
  valores: ValorAtributoOdoo[],
  o: OpcionesMapeo,
): Catalog {
  const ahora = o.ahora ?? new Date();
  const slugCat = slugsUnicos(categorias.map((c) => ({ id: String(c.id), name: c.name })));
  const idsCat = new Set(categorias.map((c) => c.id));
  const categories: Category[] = categorias.map((c) => {
    const slug = slugCat.get(String(c.id))!;
    const padre = idM2O(c.parent_id);
    return {
      id: String(c.id),
      slug,
      name: c.name.toUpperCase(),
      parentSlug: idsCat.has(padre) ? slugCat.get(String(padre))! : null,
      description: "",
      image: o.imagenCategoria(c, slug),
    };
  });

  const items = (o.itemsListaPrecios ?? []).filter((i) => itemVigente(i, ahora));
  const fijoVariante = new Map<number, number>();
  const fijoPlantilla = new Map<number, number>();
  for (const i of items) {
    if (i.applied_on === "0_product_variant" && i.product_id) fijoVariante.set(i.product_id[0], i.fixed_price);
    if (i.applied_on === "1_product" && i.product_tmpl_id) fijoPlantilla.set(i.product_tmpl_id[0], i.fixed_price);
  }
  const factorLista = o.monedaListaPrecios ? factorAUsd(o.monedas, o.monedaListaPrecios) : 1;

  const varPorPlantilla = new Map<number, VarianteOdoo[]>();
  for (const v of variantes) {
    const t = idM2O(v.product_tmpl_id);
    varPorPlantilla.set(t, [...(varPorPlantilla.get(t) ?? []), v]);
  }
  const valPorId = new Map(valores.map((v) => [v.id, v]));
  const slugProd = slugsUnicos(plantillas.map((p) => ({ id: String(p.id), name: p.name })));

  const products: Product[] = [];
  for (const t of plantillas) {
    const vs = varPorPlantilla.get(t.id) ?? [];
    if (!vs.length) continue;
    const factorBase = factorAUsd(o.monedas, nombreM2O(t.currency_id) || "USD");

    const precioUsd = (v: VarianteOdoo) => {
      const fijo = fijoVariante.get(v.id) ?? fijoPlantilla.get(t.id);
      return redondear2(fijo != null ? fijo * factorLista : v.lst_price * factorBase);
    };

    // Atributos a partir de los valores usados por las variantes de esta plantilla.
    const attrs = new Map<string, ProductAttribute>();
    for (const v of vs) {
      for (const idVal of v.product_template_attribute_value_ids) {
        const val = valPorId.get(idVal);
        if (!val) continue;
        const nombre = nombreM2O(val.attribute_id);
        const a = attrs.get(nombre) ?? { name: nombre, variant: vs.length > 1, values: [] };
        const slug = slugify(val.name);
        if (!a.values.some((x) => x.slug === slug)) a.values.push({ slug, name: val.name });
        attrs.set(nombre, a);
      }
    }

    const enStock = (q?: number) => !o.controlarStock || (q ?? 0) > 0;
    const variants: Variant[] = vs.map((v) => {
      const atributos: Record<string, string | null> = {};
      for (const idVal of v.product_template_attribute_value_ids) {
        const val = valPorId.get(idVal);
        if (val) atributos[nombreM2O(val.attribute_id)] = slugify(val.name);
      }
      const precio = precioUsd(v);
      return {
        id: String(v.id),
        sku: v.default_code || "",
        price: precio,
        attributes: atributos,
        inStock: enStock(v.qty_available),
        purchasable: precio > 0,
      };
    });

    const comprables = variants.filter((v) => v.purchasable);
    const precios = (comprables.length ? comprables : variants).map((v) => v.price);
    const version = versionImagen(t.write_date);
    const imagenes = [
      { src: urlImagenOdoo("product.template", t.id, version), alt: t.name, width: 1024, height: 1024 },
      ...(o.imagenesExtra?.[t.id] ?? []).map((id) => ({
        src: urlImagenOdoo("product.image", id, version),
        alt: t.name,
        width: 1024,
        height: 1024,
      })),
    ];
    const cats = o.categoriasPublicas ? (t.public_categ_ids ?? []) : [idM2O(t.categ_id)];

    products.push({
      id: String(t.id),
      slug: slugProd.get(String(t.id))!,
      name: t.name,
      sku: t.default_code || "",
      type: vs.length > 1 ? "variable" : "simple",
      shortDescription: textoAHtml(t.description_sale),
      description: "",
      price: Math.min(...precios),
      priceMax: Math.max(...precios),
      currency: "USD",
      images: imagenes,
      categorySlugs: cats.filter((c) => idsCat.has(c)).map((c) => slugCat.get(String(c))!),
      attributes: [...attrs.values()],
      variants,
      inStock: variants.some((v) => v.inStock && v.purchasable),
    });
  }

  return { generatedAt: ahora.toISOString(), source: "odoo", currency: "USD", categories, products };
}

export interface OrdenOdoo {
  id: number;
  name: string;
  state: string;
  amount_total: number;
  currency_id: M2O;
  reference: string | false;
  partner_id: M2O;
  date_order: string;
  email?: string;
}

export interface LineaOrdenOdoo {
  name: string;
  product_uom_qty: number;
  price_unit: number;
  price_subtotal: number;
  display_type?: string | false;
}

export function estadoOrden(state: string): OrderStatus {
  if (state === "sale" || state === "done") return "paid";
  if (state === "cancel") return "cancelled";
  return "pending_payment";
}

export function mapearOrden(o: OrdenOdoo, lineas: LineaOrdenOdoo[], email = ""): Order {
  return {
    ref: o.name,
    status: estadoOrden(o.state),
    createdAt: new Date(o.date_order.replace(" ", "T") + "Z").toISOString(),
    customer: { name: nombreM2O(o.partner_id), email },
    lines: lineas
      .filter((l) => !l.display_type)
      .map((l) => ({
        name: l.name.split("\n")[0],
        quantity: l.product_uom_qty,
        unitPrice: l.price_unit,
        subtotal: l.price_subtotal,
      })),
    total: o.amount_total,
    currency: nombreM2O(o.currency_id) || "USD",
    paymentReference: o.reference || null,
  };
}
