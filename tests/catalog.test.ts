import { describe, expect, it } from "vitest";
import catalogoJson from "@/data/seed/catalog.json";
import {
  buscarProductos,
  categoriasRaiz,
  completarImagenesCategoria,
  cotizar,
  etiquetaOpciones,
  productoPorSlug,
  productosDeCategoria,
  productosRelacionados,
  redondear2,
  resolverVariante,
  slugify,
  slugsUnicos,
  subcategorias,
  valoresDisponibles,
} from "@/lib/commerce/catalog";
import type { Catalog } from "@/lib/commerce/types";

const catalogo = catalogoJson as unknown as Catalog;
const envio = { id: "la-paz", label: "Envío La Paz", priceUsd: 5 };

describe("slugs", () => {
  it("normaliza acentos, eñes y signos", () => {
    expect(slugify("Joyería & Niños: Ñandú")).toBe("joyeria-ninos-nandu");
    expect(slugify("  ")).toBe("item");
  });

  it("desambigua slugs repetidos con el id", () => {
    const m = slugsUnicos([
      { id: "1", name: "Chal" },
      { id: "2", name: "Chal" },
    ]);
    expect([...m.values()]).toEqual(["chal", "chal-2"]);
  });

  it("redondea a centavos", () => {
    expect(redondear2(1.005)).toBe(1.01);
  });
});

describe("catálogo semilla", () => {
  it("contiene los 57 productos importados con imágenes locales", () => {
    expect(catalogo.products).toHaveLength(57);
    expect(catalogo.products.every((p) => p.images.every((i) => i.src.startsWith("/media/productos/")))).toBe(true);
  });

  it("incluye los productos de subcategorías en la categoría padre", () => {
    const hijas = subcategorias(catalogo, "carteras-billeteras").map((c) => c.slug);
    expect(hijas).toEqual(expect.arrayContaining(["billeteras", "carteras"]));
    const padre = productosDeCategoria(catalogo, "carteras-billeteras");
    const nietos = productosDeCategoria(catalogo, "billeteras");
    expect(nietos.every((p) => padre.includes(p))).toBe(true);
  });

  it("lista solo categorías raíz con productos", () => {
    const raiz = categoriasRaiz(catalogo);
    expect(raiz.every((c) => c.parentSlug === null)).toBe(true);
    expect(raiz.map((c) => c.slug)).toContain("mujer");
  });

  it("busca por nombre sin distinguir acentos", () => {
    expect(buscarProductos(catalogo, "SWEATER").length).toBeGreaterThan(0);
    expect(buscarProductos(catalogo, "x")).toEqual([]);
  });

  it("propone relacionados de la misma categoría", () => {
    const p = productoPorSlug(catalogo, "sweater-cierre-entero")!;
    const rel = productosRelacionados(catalogo, p);
    expect(rel.every((r) => r.id !== p.id && r.categorySlugs.some((s) => p.categorySlugs.includes(s)))).toBe(true);
  });
});

describe("búsqueda en singular y plural", () => {
  const nombres = (q: string, c: Catalog = catalogo) => buscarProductos(c, q).map((p) => p.name);

  it.each([
    ["abrigo", "abrigos"],
    ["joya", "joyas"],
    ["joyería", "JOYAS"],
    ["collar", "collares"],
    ["cinturón", "cinturones"],
    ["jabón", "jabones"],
    ["gorro", "gorros"],
    ["bufanda", "bufandas"],
    ["cuello", "cuellos"],
    ["mujer", "mujeres"],
    ["ruana", "ruanas"],
    ["sal", "sales"],
  ])("«%s» y «%s» encuentran lo mismo", (singular, plural) => {
    expect(nombres(singular).length).toBeGreaterThan(0);
    expect(nombres(plural)).toEqual(nombres(singular));
  });

  it("«chales» encuentra los chales sin arrastrar los chalecos", () => {
    expect(nombres("chales")).toEqual(expect.arrayContaining(["CHAL SIMPLE TELAR", "CHAL PREMIUM"]));
    expect(nombres("chales")).not.toContain("Jackie");
    // El singular conserva lo que ya encontraba por fragmento, incluidos los chalecos.
    expect(nombres("chal")).toEqual(expect.arrayContaining([...nombres("chales"), "Jackie"]));
  });

  it("no convierte en resultado el recorte de una palabra que termina en s", () => {
    expect(nombres("ponchos")).toEqual([]);
    // «mes» se recorta a «me» y «m»: como fragmento estarían en casi todo el catálogo.
    expect(nombres("mes")).toEqual([]);
    expect(nombres("!!")).toEqual([]);
  });

  // Como llega de Odoo: nombres en mayúsculas, texto plano largo convertido a párrafos y la categoría al final.
  const producto = (id: string, name: string, texto = "") => ({
    ...catalogo.products[0],
    id,
    name,
    shortDescription: `<p>${texto}</p>`,
    categorySlugs: ["joyeria"],
  });
  const deOdoo: Catalog = {
    ...catalogo,
    products: [
      producto("1", "PONCHO ANDINO"),
      producto("2", "BASTÓN", `${"Tallado a mano en madera. ".repeat(5)}Incluye cruz de plata.`),
      producto("3", "CRUCES DE PLATA"),
      producto("4", "TRAJE GRIS"),
    ],
  };

  it.each([
    ["poncho", "ponchos", ["PONCHO ANDINO"]],
    ["cruz", "cruces", ["CRUCES DE PLATA", "BASTÓN"]],
    ["traje", "trajes", ["TRAJE GRIS"]],
    ["gris", "grises", ["TRAJE GRIS"]],
    ["baston", "bastones", ["BASTÓN"]],
  ])("con un catálogo como el de Odoo, «%s» y «%s»", (singular, plural, esperado) => {
    expect(nombres(singular, deOdoo)).toEqual(esperado);
    expect(nombres(plural, deOdoo)).toEqual(esperado);
  });

  it("examina también lo que queda más allá de los 80 caracteres: descripción y categoría", () => {
    expect(nombres("madera joyas", deOdoo)).toEqual(["BASTÓN"]);
    expect(nombres("joyas", deOdoo)).toHaveLength(4);
  });
});

describe("orden y precisión de la búsqueda", () => {
  const nombres = (q: string) => buscarProductos(catalogo, q).map((p) => p.name.toLowerCase());

  it.each(["gorro", "billetera", "bufanda"])("«%s»: primero los productos que lo llevan en el nombre", (q) => {
    const conNombre = nombres(q).map((n) => n.includes(q));
    expect(conNombre).toContain(true);
    expect(conNombre).toContain(false);
    expect(conNombre.lastIndexOf(true)).toBeLessThan(conNombre.indexOf(false));
  });

  it.each([
    ["capa de alpaca", "capa alpaca"],
    ["abrigo en alpaca", "abrigo alpaca"],
    ["abrigo para mujer", "abrigo mujer"],
  ])("«%s» encuentra lo mismo que «%s»", (con, sin) => {
    expect(nombres(con).length).toBeGreaterThan(0);
    expect(nombres(con)).toEqual(nombres(sin));
  });

  it("un término corto no coincide dentro de otra palabra", () => {
    const res = buscarProductos(catalogo, "res");
    const palabraCon = /(^|[^a-záéíóúñ])res/i;
    for (const p of res) expect(`${p.name} ${p.shortDescription} ${p.categorySlugs.join(" ")}`).toMatch(palabraCon);
    expect(res.length).toBeLessThan(catalogo.products.length / 3);
  });
});

describe("variantes", () => {
  const sweater = productoPorSlug(catalogo, "sweater-cierre-entero")!;

  it("resuelve variante con atributo comodín (Talla cualquiera)", () => {
    const v = resolverVariante(sweater, { Color: "mgo", Talla: "m" });
    expect(v?.id).toBe("6279");
    expect(resolverVariante(sweater, { Color: "mgo" })).toBeNull();
  });

  it("calcula valores disponibles según la selección", () => {
    const tallas = valoresDisponibles(sweater, "Talla", { Color: "azm" });
    expect(tallas.has("xl")).toBe(true);
    expect(valoresDisponibles(sweater, "Inexistente", {}).size).toBe(0);
  });

  it("arma la etiqueta legible de opciones", () => {
    expect(etiquetaOpciones(sweater, { Color: "mgo", Talla: "l" })).toBe("Color: Marengo · Talla: L");
  });
});

describe("cotizar", () => {
  const sweater = productoPorSlug(catalogo, "sweater-cierre-entero")!;
  const simple = catalogo.products.find((p) => p.type === "simple" && p.price > 0)!;

  it("usa precios del catálogo y suma el envío", () => {
    const q = cotizar(
      catalogo,
      [
        { productId: sweater.id, variantId: "6279", options: { Talla: "m" }, quantity: 2 },
        { productId: simple.id, variantId: null, quantity: 1 },
      ],
      envio,
    );
    expect(q.issues).toEqual([]);
    expect(q.lines[0]).toMatchObject({ unitPrice: 165, quantity: 2, subtotal: 330, optionsLabel: "Color: Marengo · Talla: M" });
    expect(q.total).toBe(redondear2(330 + simple.price + 5));
  });

  it("reporta líneas inválidas sin sumarlas", () => {
    const q = cotizar(
      catalogo,
      [
        { productId: "no-existe", variantId: null, quantity: 1 },
        { productId: simple.id, variantId: null, quantity: 99 },
        { productId: sweater.id, variantId: "6279", quantity: 1 },
        { productId: sweater.id, variantId: "999", quantity: 1 },
      ],
      envio,
    );
    expect(q.lines).toHaveLength(0);
    expect(q.issues).toHaveLength(4);
    expect(q.shipping).toBeNull();
    expect(q.total).toBe(0);
  });

  it("rechaza variantes con precio 0 (dato a corregir en el origen)", () => {
    const guantes = catalogo.products.find((p) => p.variants.some((v) => v.id === "7536"))!;
    const v = guantes.variants.find((x) => x.id === "7536")!;
    const opciones = Object.fromEntries(guantes.attributes.filter((a) => a.variant).map((a) => [a.name, v.attributes[a.name] ?? a.values[0].slug]));
    const q = cotizar(catalogo, [{ productId: guantes.id, variantId: "7536", options: opciones, quantity: 1 }], null);
    expect(q.issues[0].message).toMatch(/no está a la venta/);
  });
});

describe("imágenes de categoría", () => {
  it("usa la imagen del primer producto cuando la categoría no tiene una propia", () => {
    const completo = completarImagenesCategoria(catalogo);
    const gorros = completo.categories.find((x) => x.slug === "gorros-y-guantes");
    expect(catalogo.categories.find((x) => x.slug === "gorros-y-guantes")?.image).toBeNull();
    expect(gorros?.image).toMatch(/^\/media\/productos\//);
    expect(completo.categories.find((x) => x.slug === "mujer")?.image).toBe("/media/sitio/categoria-mujer.jpg");
  });

  it("devuelve el mismo objeto si todas tienen imagen", () => {
    const lleno: Catalog = { ...catalogo, categories: catalogo.categories.map((x) => ({ ...x, image: x.image ?? "/x.jpg" })) };
    expect(completarImagenesCategoria(lleno)).toBe(lleno);
  });
});
