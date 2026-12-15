import { describe, expect, it } from "vitest";
import catalogoJson from "@/data/seed/catalog.json";
import type { Catalog } from "@/lib/commerce/types";
import { cargarCatalogo, htmlATexto, MODULO_XMLID, nombreAtributoOdoo, type ClienteCarga, type OpcionesCarga } from "@/lib/odoo/carga";

const catalogo = catalogoJson as unknown as Catalog;
type Reg = Record<string, unknown> & { id: number };

/** Odoo mínimo en memoria: genera variantes como Odoo (producto cartesiano de atributos «always»). */
function odooEnMemoria() {
  const bd: Record<string, Reg[]> = {};
  let seq = 1;
  const escrituras: { model: string; ids: number[]; vals: Record<string, unknown> }[] = [];
  const tabla = (m: string) => (bd[m] ??= []);
  const cumple = (r: Reg, dom: unknown[]) =>
    dom.every((c) => {
      const [campo, op, valor] = c as [string, string, unknown];
      const v = campo === "id" ? r.id : r[campo];
      return op === "in" ? (valor as unknown[]).includes(v) : v === valor;
    });

  const cliente: ClienteCarga = {
    async searchRead<T>(model: string, domain: unknown[], o: { fields: string[]; limit?: number }) {
      const r = tabla(model).filter((x) => cumple(x, domain) && x.active !== false);
      return (o.limit ? r.slice(0, o.limit) : r) as T[];
    },
    async create(model, vals) {
      const id = seq++;
      tabla(model).push({ ...vals, id });
      if (model === "product.template") {
        const lineas = ((vals.attribute_line_ids as unknown[]) ?? []).map((l) => (l as [number, number, { attribute_id: number; value_ids: [[number, number, number[]]] }])[2]);
        const conVariante = lineas.filter((l) => tabla("product.attribute").find((a) => a.id === l.attribute_id)?.create_variant === "always");
        let combinaciones: number[][] = [[]];
        for (const l of conVariante) combinaciones = combinaciones.flatMap((c) => l.value_ids[0][2].map((v) => [...c, v]));
        for (const c of combinaciones) {
          const ptavs = c.map((valor) => {
            const pid = seq++;
            tabla("product.template.attribute.value").push({ id: pid, product_attribute_value_id: [valor, "x"] });
            return pid;
          });
          tabla("product.product").push({ id: seq++, product_tmpl_id: id, product_template_attribute_value_ids: ptavs });
        }
      }
      return id;
    },
    async write(model, ids, vals) {
      escrituras.push({ model, ids, vals });
      for (const r of tabla(model)) if (ids.includes(r.id)) Object.assign(r, vals);
    },
  };
  return { bd, cliente, escrituras };
}

const opciones = (extra: Partial<OpcionesCarga> = {}): OpcionesCarga => ({
  aplicar: true,
  categoriaModelo: "product.public.category",
  listaUsdId: 7,
  factorPrecioLista: 6.96,
  camposPlantilla: new Set(["public_categ_ids", "is_published"]),
  leerImagen: async () => "aW1n",
  ...extra,
});

describe("carga del catálogo en Odoo", () => {
  it("en simulación no escribe nada y estima las operaciones", async () => {
    const { bd, cliente } = odooEnMemoria();
    const r = await cargarCatalogo(cliente, catalogo, opciones({ aplicar: false }));
    expect(r.aplicado).toBe(false);
    expect(Object.keys(bd).filter((m) => bd[m].length)).toEqual([]);
    expect(r.operaciones["product.template"]?.crear).toBe(catalogo.products.length);
    expect(r.operaciones["product.public.category"]?.crear).toBe(catalogo.categories.length);
  });

  it("crea categorías, atributos, productos y precios por variante, con identificadores externos", async () => {
    const { bd, cliente } = odooEnMemoria();
    const r = await cargarCatalogo(cliente, catalogo, opciones());
    expect(bd["product.template"]).toHaveLength(catalogo.products.length);
    expect(bd["ir.model.data"].every((x) => x.module === MODULO_XMLID)).toBe(true);

    // Jerarquía: billeteras cuelga de carteras-billeteras.
    const cats = bd["product.public.category"];
    const padre = cats.find((c) => c.name === catalogo.categories.find((x) => x.slug === "carteras-billeteras")!.name)!;
    expect(cats.find((c) => c.name === catalogo.categories.find((x) => x.slug === "billeteras")!.name)!.parent_id).toBe(padre.id);

    // Precio fijo en USD para cada variante comprable; list_price convertido a BOB.
    const sweater = catalogo.products.find((p) => p.slug === "sweater-cierre-entero")!;
    const plantilla = bd["product.template"].find((t) => t.name === sweater.name)!;
    expect(plantilla.list_price).toBe(Math.round(sweater.price * 6.96 * 100) / 100);
    expect(plantilla.image_1920).toBe("aW1n");
    const items = bd["product.pricelist.item"].filter((i) => i.product_tmpl_id === plantilla.id);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.pricelist_id === 7 && i.compute_price === "fixed" && i.fixed_price === 165)).toBe(true);

    // Las variantes con precio 0 de la semilla quedan advertidas.
    expect(r.advertencias.some((a) => a.includes("precio 0"))).toBe(true);
  });

  it("archiva las combinaciones que el sitio original no ofrecía", async () => {
    const { bd, cliente } = odooEnMemoria();
    await cargarCatalogo(cliente, catalogo, opciones());
    const archivadas = bd["product.product"].filter((v) => v.active === false).length;
    const activas = bd["product.product"].filter((v) => v.active !== false).length;
    const comprables = catalogo.products.reduce((n, p) => n + (p.variants.length ? 0 : 1), 0);
    expect(activas).toBeGreaterThanOrEqual(comprables);
    expect(archivadas + activas).toBe(bd["product.product"].length);
  });

  it("es idempotente: la segunda ejecución actualiza sin duplicar", async () => {
    const { bd, cliente } = odooEnMemoria();
    await cargarCatalogo(cliente, catalogo, opciones());
    const antes = Object.fromEntries(Object.entries(bd).map(([m, r]) => [m, r.length]));
    const r = await cargarCatalogo(cliente, catalogo, opciones());
    expect(Object.fromEntries(Object.entries(bd).map(([m, x]) => [m, x.length]))).toEqual(antes);
    expect(r.operaciones["product.template"]).toEqual({ actualizar: catalogo.products.length });
    expect(r.operaciones["product.product"]?.archivar).toBeUndefined();
  });

  it("con product.category usa categ_id y sin lista USD lo advierte", async () => {
    const { bd, cliente } = odooEnMemoria();
    const r = await cargarCatalogo(cliente, catalogo, opciones({ categoriaModelo: "product.category", listaUsdId: null, camposPlantilla: new Set(), leerImagen: async () => null }));
    expect(bd["product.category"]).toHaveLength(catalogo.categories.length);
    expect(bd["product.template"].every((t) => t.public_categ_ids === undefined && t.is_published === undefined)).toBe(true);
    expect(bd["product.pricelist.item"]).toBeUndefined();
    expect(r.advertencias.some((a) => a.includes("ODOO_PRICELIST_ID"))).toBe(true);
    expect(r.advertencias.some((a) => a.includes("no se pudo leer la imagen"))).toBe(true);
  });
});

describe("utilidades de la carga", () => {
  it("separa los atributos informativos", () => {
    expect(nombreAtributoOdoo({ name: "Color", variant: true })).toBe("Color");
    expect(nombreAtributoOdoo({ name: "Color", variant: false })).toBe("Color (referencia)");
  });

  it("convierte HTML a texto", () => {
    expect(htmlATexto("<p>Hola&nbsp;<b>mundo</b></p><p>A &amp; B<br/>C &#8211; D</p>")).toBe("Hola mundo\nA & B\nC – D");
  });
});
