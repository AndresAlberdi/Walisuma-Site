import type { CartItemInput, Catalog, Category, PricedLine, Product, Quote, Variant } from "./types";

/** Funciones puras sobre el catálogo: sin E/S, aptas para servidor, cliente y pruebas. */

export const CANTIDAD_MAXIMA = 10;
export const LINEAS_MAXIMAS = 30;

/** Minúsculas y sin tildes, para slugs y búsqueda. */
const normalizar = (texto: string) =>
  texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export function slugify(texto: string): string {
  return normalizar(texto)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "item";
}

/** Asigna slugs únicos conservando el primero y desambiguando con el id. */
export function slugsUnicos<T extends { id: string; name: string }>(items: T[]): Map<string, string> {
  const usados = new Set<string>();
  const res = new Map<string, string>();
  for (const it of items) {
    let s = slugify(it.name);
    if (usados.has(s)) s = `${s}-${it.id}`;
    usados.add(s);
    res.set(it.id, s);
  }
  return res;
}

export function redondear2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export const productoPorSlug = (c: Catalog, slug: string) => c.products.find((p) => p.slug === slug) ?? null;
export const productoPorId = (c: Catalog, id: string) => c.products.find((p) => p.id === id) ?? null;
export const categoriaPorSlug = (c: Catalog, slug: string) => c.categories.find((x) => x.slug === slug) ?? null;

/** Categorías de primer nivel con al menos un producto (en ella o en sus hijas). */
export function categoriasRaiz(c: Catalog): Category[] {
  return c.categories.filter((x) => !x.parentSlug && productosDeCategoria(c, x.slug).length > 0);
}

export function subcategorias(c: Catalog, slug: string): Category[] {
  return c.categories.filter((x) => x.parentSlug === slug);
}

/** Productos de la categoría y de todas sus descendientes. */
export function productosDeCategoria(c: Catalog, slug: string): Product[] {
  const slugs = new Set([slug]);
  let crecio = true;
  while (crecio) {
    crecio = false;
    for (const x of c.categories) {
      if (x.parentSlug && slugs.has(x.parentSlug) && !slugs.has(x.slug)) {
        slugs.add(x.slug);
        crecio = true;
      }
    }
  }
  return c.products.filter((p) => p.categorySlugs.some((s) => slugs.has(s)));
}

/**
 * Completa la imagen de las categorías que no tienen una propia (en el sitio
 * original, «Gorros y guantes») con la del primer producto de la categoría o de
 * sus descendientes que tenga imagen. No modifica el catálogo recibido.
 */
export function completarImagenesCategoria(c: Catalog): Catalog {
  if (c.categories.every((x) => x.image)) return c;
  return {
    ...c,
    categories: c.categories.map((x) =>
      x.image ? x : { ...x, image: productosDeCategoria(c, x.slug).find((p) => p.images.length)?.images[0].src ?? null },
    ),
  };
}

const palabras = (texto: string) => normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean);

/** Palabras que los textos del catálogo nombran de otra forma: la joyería figura solo como categoría. */
const EQUIVALENCIAS = new Map([["joya", "joyeria"]]);

/** No distinguen un producto de otro: «capa de alpaca» busca capas y alpaca. */
const CONECTORES = new Set(["de", "del", "la", "las", "el", "los", "en", "con", "para", "por", "un", "una", "al"]);

/** Posibles singulares (y el plural en -ces) de un término; solo valen como palabra entera. */
function formas(termino: string): string[] {
  const res = [termino];
  if (termino.endsWith("s")) res.push(termino.slice(0, -1));
  if (termino.endsWith("es")) res.push(termino.slice(0, -2));
  if (termino.endsWith("ces")) res.push(`${termino.slice(0, -3)}z`);
  if (termino.endsWith("z")) res.push(`${termino.slice(0, -1)}ces`);
  return res.concat(res.flatMap((f) => EQUIVALENCIAS.get(f) ?? []));
}

export function buscarProductos(c: Catalog, consulta: string): Product[] {
  const terminos = palabras(consulta)
    .filter((t) => t.length > 1 && !CONECTORES.has(t))
    .map((t) => ({ texto: t, formas: formas(t) }));
  if (!terminos.length) return [];
  const coincide = (texto: string) => {
    const pajar = palabras(texto);
    const junto = pajar.join("-");
    const enteras = new Set(pajar);
    return terminos.every((t) => {
      // Un término corto aparece dentro de muchas palabras («res» en «colores»): vale solo al comienzo.
      const literal = t.texto.length > 3 ? junto.includes(t.texto) : pajar.some((w) => w.startsWith(t.texto));
      return literal || t.formas.some((f) => enteras.has(f));
    });
  };
  // Sin `slugify`: recorta a 80 caracteres y dejaba fuera la descripción larga y las categorías.
  const hallados = c.products.filter((p) => coincide(`${p.name} ${p.shortDescription.replace(/<[^>]+>/g, " ")} ${p.categorySlugs.join(" ")}`));
  const porNombre = new Set(hallados.filter((p) => coincide(p.name)));
  return [...porNombre, ...hallados.filter((p) => !porNombre.has(p))];
}

export function productosRelacionados(c: Catalog, p: Product, n = 4): Product[] {
  return c.products.filter((x) => x.id !== p.id && x.categorySlugs.some((s) => p.categorySlugs.includes(s))).slice(0, n);
}

export const atributosDeVariante = (p: Product) => p.attributes.filter((a) => a.variant && a.values.length > 0);

/**
 * Resuelve la variante para una selección de atributos. Un valor null en la variante
 * es comodín. Si varias coinciden, gana la más específica (menos comodines).
 */
export function resolverVariante(p: Product, seleccion: Record<string, string>): Variant | null {
  const attrs = atributosDeVariante(p);
  if (attrs.some((a) => !seleccion[a.name])) return null;
  const candidatas = p.variants
    .filter((v) => attrs.every((a) => v.attributes[a.name] == null || v.attributes[a.name] === seleccion[a.name]))
    .map((v) => ({ v, comodines: attrs.filter((a) => v.attributes[a.name] == null).length }))
    .sort((a, b) => a.comodines - b.comodines);
  return candidatas[0]?.v ?? null;
}

/** Valores disponibles de un atributo, dado lo ya elegido en los demás. */
export function valoresDisponibles(p: Product, atributo: string, seleccion: Record<string, string>): Set<string> {
  const attr = p.attributes.find((a) => a.name === atributo);
  const res = new Set<string>();
  if (!attr) return res;
  for (const v of p.variants) {
    if (!v.purchasable || !v.inStock) continue;
    const compatible = Object.entries(seleccion).every(
      ([k, val]) => k === atributo || v.attributes[k] == null || v.attributes[k] === val,
    );
    if (!compatible) continue;
    const propio = v.attributes[atributo];
    if (propio == null) attr.values.forEach((x) => res.add(x.slug));
    else res.add(propio);
  }
  return res;
}

export function etiquetaOpciones(p: Product, opciones: Record<string, string>): string {
  return atributosDeVariante(p)
    .map((a) => {
      const val = a.values.find((x) => x.slug === opciones[a.name]);
      return val ? `${a.name}: ${val.name}` : null;
    })
    .filter(Boolean)
    .join(" · ");
}

/**
 * Cotiza un carrito con precios del catálogo (nunca con precios enviados por el cliente).
 * Las líneas inválidas se reportan en `issues` y no suman al total.
 */
export function cotizar(
  c: Catalog,
  items: CartItemInput[],
  envio: { id: string; label: string; priceUsd: number } | null,
): Quote {
  const lines: PricedLine[] = [];
  const issues: Quote["issues"] = [];
  for (const it of items.slice(0, LINEAS_MAXIMAS)) {
    const p = productoPorId(c, it.productId);
    const problema = (message: string) => issues.push({ productId: it.productId, variantId: it.variantId, message });
    if (!p) {
      problema("El producto ya no está disponible.");
      continue;
    }
    const cantidad = Math.trunc(it.quantity);
    if (!Number.isFinite(cantidad) || cantidad < 1 || cantidad > CANTIDAD_MAXIMA) {
      problema(`La cantidad debe estar entre 1 y ${CANTIDAD_MAXIMA}.`);
      continue;
    }
    let precio = p.price;
    let sellableId = p.id;
    let opciones: Record<string, string> = {};
    let imagen = p.images[0] ?? null;
    if (p.type === "variable") {
      const v = p.variants.find((x) => x.id === it.variantId);
      if (!v) {
        problema("La variante elegida ya no está disponible.");
        continue;
      }
      opciones = Object.fromEntries(
        atributosDeVariante(p).map((a) => [a.name, v.attributes[a.name] ?? it.options?.[a.name] ?? ""]),
      );
      const incompletas = atributosDeVariante(p).filter((a) => !a.values.some((x) => x.slug === opciones[a.name]));
      if (incompletas.length) {
        problema(`Falta elegir: ${incompletas.map((a) => a.name).join(", ")}.`);
        continue;
      }
      if (!v.purchasable || !v.inStock) {
        problema("La variante elegida no está a la venta en este momento.");
        continue;
      }
      precio = v.price;
      sellableId = v.id;
      if (v.imageIndex != null && p.images[v.imageIndex]) imagen = p.images[v.imageIndex];
    } else {
      if (!p.inStock || p.price <= 0) {
        problema("El producto no está a la venta en este momento.");
        continue;
      }
      // En Odoo un producto simple se vende por su única variante (product.product).
      sellableId = p.variants[0]?.id ?? p.id;
    }
    lines.push({
      productId: p.id,
      variantId: p.type === "variable" ? sellableId : null,
      sellableId,
      name: p.name,
      optionsLabel: etiquetaOpciones(p, opciones),
      options: opciones,
      image: imagen,
      slug: p.slug,
      unitPrice: precio,
      quantity: cantidad,
      subtotal: redondear2(precio * cantidad),
    });
  }
  const subtotal = redondear2(lines.reduce((a, l) => a + l.subtotal, 0));
  const shipping = envio && lines.length ? { id: envio.id, label: envio.label, price: envio.priceUsd } : null;
  return { lines, issues, subtotal, shipping, total: redondear2(subtotal + (shipping?.price ?? 0)) };
}
