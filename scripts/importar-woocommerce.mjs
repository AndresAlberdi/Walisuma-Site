#!/usr/bin/env node
// =============================================================================
// importar-woocommerce.mjs — Extrae el catálogo público de walisuma.bo
// =============================================================================
// Versión: 1.0 | Fecha: 2026-12-15
//
// Lee la Store API pública de WooCommerce (sin credenciales) y genera:
//   - data/seed/catalog.json        catálogo normalizado (modelo de dominio del sitio)
//   - public/media/productos/*.webp imágenes de producto optimizadas
//   - public/media/sitio/*          imágenes editoriales y de marca
//
// El catálogo semilla permite operar el sitio antes de que exista el Odoo productivo
// y es la entrada de scripts/cargar-catalogo-odoo.mjs para poblar Odoo.
//
// Uso:  node scripts/importar-woocommerce.mjs [--origen https://walisuma.bo] [--sin-imagenes]
// En entornos con proxy corporativo: NODE_USE_ENV_PROXY=1 (Node >= 22.21).
// =============================================================================
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import sanitizeHtml from "sanitize-html";

const args = process.argv.slice(2);
const iOrigen = args.indexOf("--origen");
const ORIGEN = (iOrigen >= 0 && args[iOrigen + 1] ? args[iOrigen + 1] : "https://walisuma.bo").replace(/\/$/, "");
const SIN_IMAGENES = args.includes("--sin-imagenes");
const RAIZ = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR_PRODUCTOS = path.join(RAIZ, "public/media/productos");
const DIR_SITIO = path.join(RAIZ, "public/media/sitio");
const ANCHO_MAX = 1400;

/** Imágenes editoriales: nombre local -> ruta en wp-content/uploads del origen. */
const MEDIOS_SITIO = {
  "logo-oscuro.png": "2018/09/logo_walisuma_positivo-v3.png",
  "logo-claro.png": "2018/09/logo_walisuma_negativo-v6.png",
  "icono.png": "2018/09/gif-shop-logo-walisuma-v2-300x300.png",
  "slider-1.jpg": "2018/12/slider-2-v2-comp.jpg",
  "slider-2.jpg": "2018/12/slider-1-v2-comp.jpg",
  "slider-3.jpg": "2018/12/slider-7-comp.jpg",
  "slider-4.jpg": "2018/12/slider-5-comp.jpg",
  "inicio-tejedor.jpg": "2019/02/CASSA_1_editado-600x600.jpg",
  "inicio-casi-un-tesoro.jpg": "2018/12/casi-un-tesoro-v3-comp-600x600.jpg",
  "inicio-ruta.jpg": "2018/12/aguayo-v2-comp.jpg",
  "inicio-atmosfera.jpg": "2018/12/admosfera-moderna-comp.jpg",
  "banner-tienda.jpg": "2018/12/aguayo-comp.jpg",
  "banner-nosotros.jpg": "2018/12/banner-nosotros-v2-1-comp.jpg",
  "banner-materiales.jpg": "2018/10/banner-materiales-v2.jpg",
  "banner-contacto.jpg": "2018/12/banner-contactos-v4-comp.jpg",
  "nosotros-telar.jpg": "2018/12/nosotros-1-v2-comp.jpg",
  "nosotros-alma-boliviana.jpg": "2018/11/nosotros-alma-boliviana-v2.jpg",
  "contacto-foto.jpg": "2018/12/contactos-foto1_V3-comp.jpg",
  "materiales-camelidos.jpg": "2018/10/materiales-camelidos.jpg",
  "materiales-cueros.jpg": "2018/10/material-cueros.jpg",
  "materiales-otros.jpg": "2018/10/material-varios.jpg",
  "camelidos-vicuna.jpg": "2018/10/vicun%CC%83a.jpg",
  "camelidos-llama.jpg": "2018/10/camelidos-llama.jpg",
  "camelidos-alpaca.jpg": "2018/10/material-alpaca-bebe-alpaca.jpg",
  "camelidos-cuidados.jpg": "2018/10/sheeps-wool-533761_1920.jpg",
  "cueros-llama.png": "2018/10/cueros-llama.png",
  "cueros-oveja.png": "2018/10/cueros-oveja.png",
  "cueros-cocodrilo.png": "2018/10/cueros-cocodrilo.png",
  "cueros-cuidados.jpg": "2018/10/cueros-materiales.jpg",
  "otros-bolivianita.jpg": "2018/10/banner-materiales-bolivianita.jpg",
  "otros-peltre.jpg": "2018/10/731.jpg",
  "otros-fieltro.jpg": "2018/10/%C2%A9CeciliaFernandez_5352-1.jpg",
  "noticias-cuidado.jpg": "2019/12/Walisuma.jpg",
};

async function obtenerJson(url) {
  for (let intento = 1; intento <= 4; intento++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`);
      return await r.json();
    } catch (e) {
      if (intento === 4) throw e;
      await new Promise((res) => setTimeout(res, 1000 * 2 ** intento));
    }
  }
}

async function obtenerBinario(url) {
  for (let intento = 1; intento <= 4; intento++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (intento === 4) throw e;
      await new Promise((res) => setTimeout(res, 1000 * 2 ** intento));
    }
  }
}

async function existe(p) {
  try { await access(p); return true; } catch { return false; }
}

/** Elige del srcset la variante más pequeña con ancho >= 1200 px, o la mayor disponible. */
function elegirFuente(img) {
  const candidatos = (img.srcset || "")
    .split(",")
    .map((s) => s.trim().split(/\s+/))
    .filter(([u, w]) => u && w?.endsWith("w"))
    .map(([u, w]) => ({ url: u, ancho: parseInt(w, 10) }))
    .sort((a, b) => a.ancho - b.ancho);
  return (candidatos.find((c) => c.ancho >= 1200) || candidatos.at(-1) || { url: img.src }).url;
}

async function guardarWebp(url, destino) {
  if (await existe(destino)) {
    const m = await sharp(destino).metadata();
    return { width: m.width, height: m.height };
  }
  const buf = await obtenerBinario(url);
  const info = await sharp(buf)
    .rotate()
    .resize({ width: ANCHO_MAX, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(destino);
  return { width: info.width, height: info.height };
}

async function guardarSitio(nombre, rutaUploads) {
  const destino = path.join(DIR_SITIO, nombre);
  if (await existe(destino)) return;
  const buf = await obtenerBinario(`${ORIGEN}/wp-content/uploads/${rutaUploads}`);
  const img = sharp(buf).rotate().resize({ width: 1920, withoutEnlargement: true });
  if (nombre.endsWith(".png")) await img.png({ compressionLevel: 9 }).toFile(destino);
  else await img.jpeg({ quality: 78, mozjpeg: true }).toFile(destino);
}

const limpiarHtml = (html) =>
  sanitizeHtml(html || "", {
    allowedTags: ["p", "br", "strong", "em", "ul", "ol", "li"],
    allowedAttributes: {},
  }).trim();

const decodificar = (s) =>
  (s || "")
    .replace(/&amp;/g, "&").replace(/&#8211;/g, "–").replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8217;/g, "’").replace(/&quot;/g, '"').replace(/&#039;/g, "'");

const aNumero = (precio, unidadMenor) => Number(precio) / 10 ** (unidadMenor || 0);

async function main() {
  const api = `${ORIGEN}/wp-json/wc/store/v1`;
  console.log(`[1/4] Categorías y productos desde ${api}`);
  const categorias = await obtenerJson(`${api}/products/categories?per_page=100`);
  const productos = [];
  for (let pagina = 1; ; pagina++) {
    const lote = await obtenerJson(`${api}/products?per_page=100&page=${pagina}`);
    productos.push(...lote);
    if (lote.length < 100) break;
  }

  console.log(`[2/4] Variaciones de ${productos.length} productos`);
  const variaciones = new Map();
  const idsVar = productos.flatMap((p) => p.variations.map((v) => v.id));
  for (let i = 0; i < idsVar.length; i += 6) {
    const lote = await Promise.all(idsVar.slice(i, i + 6).map((id) => obtenerJson(`${api}/products/${id}`)));
    lote.forEach((v) => variaciones.set(v.id, v));
  }

  if (!SIN_IMAGENES) {
    await mkdir(DIR_PRODUCTOS, { recursive: true });
    await mkdir(DIR_SITIO, { recursive: true });
  }

  console.log("[3/4] Normalización e imágenes de producto");
  const observaciones = [];
  const salidaProductos = [];
  for (const p of productos) {
    const unidad = p.prices.currency_minor_unit;
    // Imágenes del producto + las de sus variaciones que no estén ya incluidas.
    const fuentes = [...p.images];
    for (const v of p.variations) {
      for (const img of variaciones.get(v.id)?.images || []) {
        if (!fuentes.some((f) => f.src === img.src)) fuentes.push(img);
      }
    }
    const imagenes = [];
    for (const [i, img] of fuentes.entries()) {
      const nombre = `${p.slug}-${i + 1}.webp`;
      const dim = SIN_IMAGENES ? { width: 1000, height: 1000 } : await guardarWebp(elegirFuente(img), path.join(DIR_PRODUCTOS, nombre));
      imagenes.push({ src: `/media/productos/${nombre}`, alt: decodificar(img.alt) || decodificar(p.name), ...dim, origen: img.src });
    }

    const atributos = p.attributes
      .filter((a) => a.has_variations || a.terms?.length)
      .map((a) => ({
        name: a.name,
        variant: Boolean(a.has_variations),
        values: (a.terms || []).map((t) => ({ slug: t.slug, name: decodificar(t.name) })),
      }));

    const variantes = p.variations.map((v) => {
      const det = variaciones.get(v.id);
      const precio = det ? aNumero(det.prices.price, det.prices.currency_minor_unit) : aNumero(p.prices.price, unidad);
      const imgVar = det?.images?.[0]?.src;
      const comprable = precio > 0 && Boolean(det?.is_purchasable ?? true);
      if (!comprable) observaciones.push(`Variante ${v.id} de "${p.name}" sin precio válido (${precio}); se marca no comprable.`);
      return {
        id: String(v.id),
        sku: det?.sku || "",
        price: precio,
        attributes: Object.fromEntries(v.attributes.map((a) => [a.name, a.value])),
        inStock: Boolean(det?.is_in_stock ?? true),
        purchasable: comprable,
        imageIndex: imgVar ? Math.max(0, imagenes.findIndex((im) => im.origen === imgVar)) : undefined,
      };
    });

    const precios = variantes.filter((v) => v.purchasable).map((v) => v.price);
    salidaProductos.push({
      id: String(p.id),
      slug: p.slug,
      name: decodificar(p.name),
      sku: p.sku || "",
      type: p.type === "variable" ? "variable" : "simple",
      shortDescription: limpiarHtml(p.short_description),
      description: limpiarHtml(p.description),
      price: precios.length ? Math.min(...precios) : aNumero(p.prices.price, unidad),
      priceMax: precios.length ? Math.max(...precios) : aNumero(p.prices.price, unidad),
      currency: p.prices.currency_code,
      images: imagenes.map(({ origen, ...resto }) => { void origen; return resto; }),
      categorySlugs: p.categories.map((c) => c.slug),
      attributes: atributos,
      variants: variantes,
      inStock: Boolean(p.is_in_stock),
    });
  }

  const salidaCategorias = categorias
    .filter((c) => c.slug !== "sin_categoria")
    .map((c) => {
      const padre = categorias.find((x) => x.id === c.parent);
      return {
        id: String(c.id),
        slug: c.slug,
        name: decodificar(c.name),
        parentSlug: padre ? padre.slug : null,
        description: limpiarHtml(c.description),
        image: c.image ? `/media/sitio/categoria-${c.slug}.jpg` : null,
        origenImagen: c.image?.src || null,
      };
    });

  if (!SIN_IMAGENES) {
    console.log("[4/4] Imágenes editoriales y de categorías");
    for (const [nombre, ruta] of Object.entries(MEDIOS_SITIO)) await guardarSitio(nombre, ruta);
    for (const c of salidaCategorias) {
      if (c.origenImagen) await guardarSitio(`categoria-${c.slug}.jpg`, c.origenImagen.split("/wp-content/uploads/")[1]);
    }
  }

  const catalogo = {
    generatedAt: new Date().toISOString(),
    source: ORIGEN,
    currency: "USD",
    categories: salidaCategorias.map(({ origenImagen, ...c }) => { void origenImagen; return c; }),
    products: salidaProductos,
    notes: observaciones,
  };
  await mkdir(path.join(RAIZ, "data/seed"), { recursive: true });
  await writeFile(path.join(RAIZ, "data/seed/catalog.json"), JSON.stringify(catalogo, null, 2) + "\n");
  console.log(`Listo: ${salidaProductos.length} productos, ${salidaCategorias.length} categorías, ${observaciones.length} observaciones.`);
  observaciones.forEach((o) => console.log(`  - ${o}`));
}

main().catch((e) => {
  console.error(`[ERROR] ${e.message}`);
  process.exit(1);
});
