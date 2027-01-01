import { describe, expect, it, vi } from "vitest";
import { resumenPublico } from "@/lib/checkout/servicio";
import { construirConfig } from "@/lib/config";
import { OdooClient, OdooError } from "@/lib/odoo/client";
import { estadoOrden, factorAUsd, mapearOrden, tasaUsdBob, textoAHtml, versionImagen } from "@/lib/odoo/mapeo";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

const CLAVE = "clave-api-de-prueba-0123456789";

function cliente(protocol: "json2" | "jsonrpc", bd = bdEjemplo(), fallar?: (m: string, me: string) => boolean) {
  const falso = crearOdooFalso(bd, { fallar });
  const c = new OdooClient({
    url: "https://erp.walisuma.test/",
    db: "walisuma",
    apiKey: CLAVE,
    login: "api@walisuma.bo",
    protocol,
    fetchImpl: falso.fetchImpl,
    context: { lang: "es_BO" },
  });
  return { c, ...falso };
}

function config(extra: Record<string, string> = {}) {
  return construirConfig({
    COMMERCE_PROVIDER: "odoo",
    ODOO_URL: "https://erp.walisuma.test",
    ODOO_DB: "walisuma",
    ODOO_API_KEY: CLAVE,
    ODOO_CATEGORY_ROOT_ID: "10",
    ODOO_PUBLISHED_FIELD: "is_published",
    ODOO_PRICELIST_ID: "7",
    ODOO_SHIPPING_PRODUCT_ID: "1020",
    ...extra,
  });
}

describe("OdooClient", () => {
  it("JSON-2: envía argumentos con nombre, clave bearer y base de datos", async () => {
    const { c, llamadas } = cliente("json2");
    const r = await c.searchRead("res.partner", [["email", "=ilike", "CLIENTE@ejemplo.bo"]], { fields: ["name"], limit: 1 });
    expect(r).toEqual([{ id: 50, name: "Cliente Existente" }]);
    expect(llamadas[0]).toMatchObject({
      via: "json2",
      model: "res.partner",
      method: "search_read",
      headers: { authorization: `bearer ${CLAVE}`, "x-odoo-database": "walisuma" },
      body: { domain: [["email", "=ilike", "CLIENTE@ejemplo.bo"]], fields: ["name"], limit: 1, context: { lang: "es_BO" } },
    });
  });

  it("JSON-RPC: autentica una vez y usa execute_kw con argumentos posicionales", async () => {
    const { c, llamadas } = cliente("jsonrpc");
    await c.searchRead("res.currency", [], { fields: ["name"] });
    const id = await c.create("res.partner", { name: "Nuevo" });
    await c.write("res.partner", [id], { phone: "777" });
    expect(llamadas.filter((l) => l.method === "authenticate")).toHaveLength(1);
    expect(typeof id).toBe("number");
    const params = (llamadas[1].body as { params: { args: unknown[] } }).params.args;
    expect(params.slice(0, 5)).toEqual(["walisuma", 2, CLAVE, "res.currency", "search_read"]);
  });

  it("JSON-2: normaliza el id devuelto por create y escribe", async () => {
    const { c, bd } = cliente("json2");
    const id = await c.create("crm.lead", { name: "x" });
    await c.write("crm.lead", [id], { name: "y" });
    expect(bd["crm.lead"].find((r) => r.id === id)?.name).toBe("y");
    expect((await c.read("crm.lead", [id], ["name"]))[0]).toEqual({ id, name: "y" });
  });

  it("traduce errores HTTP y de JSON-RPC sin exponer la clave", async () => {
    const malo = new OdooClient({ url: "https://erp.walisuma.test", db: "walisuma", apiKey: "otra-clave-incorrecta-123", protocol: "json2", fetchImpl: crearOdooFalso(bdEjemplo()).fetchImpl });
    const e = await malo.searchRead("res.partner", [], { fields: ["name"] }).catch((x) => x);
    expect(e).toBeInstanceOf(OdooError);
    expect(e.status).toBe(401);
    expect(e.message).not.toContain("otra-clave");

    const { c } = cliente("jsonrpc", bdEjemplo(), (m) => m === "sale.order");
    await expect(c.searchRead("sale.order", [], { fields: ["name"] })).rejects.toThrow(/Acceso denegado/);

    const rpcMalo = new OdooClient({ url: "https://x", db: "d", apiKey: "mala-clave-0000000000", login: "u", protocol: "jsonrpc", fetchImpl: crearOdooFalso(bdEjemplo()).fetchImpl });
    await expect(rpcMalo.searchRead("res.partner", [], { fields: [] })).rejects.toThrow(/Credenciales/);
  });

  it("reporta caídas de red y respuestas no JSON", async () => {
    const caido = new OdooClient({ url: "https://x", db: "d", apiKey: CLAVE, protocol: "json2", fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    await expect(caido.searchRead("res.partner", [], { fields: [] })).rejects.toThrow(/sin conexión/);
    const html = new OdooClient({ url: "https://x", db: "d", apiKey: CLAVE, protocol: "json2", fetchImpl: (async () => new Response("<html>", { status: 502 })) as typeof fetch });
    await expect(html.searchRead("res.partner", [], { fields: [] })).rejects.toThrow(/no JSON/);
  });
});

describe("mapeo Odoo", () => {
  it("convierte texto plano a HTML escapado", () => {
    expect(textoAHtml("Hola <b>\nlínea\n\nSegundo")).toBe("<p>Hola &lt;b&gt;<br>línea</p><p>Segundo</p>");
    expect(textoAHtml(false)).toBe("");
  });

  it("calcula tasas y factores desde res.currency", () => {
    const m = [{ name: "BOB", rate: 1 }, { name: "USD", rate: 0.143678 }];
    expect(tasaUsdBob(m)).toBeCloseTo(6.96, 2);
    expect(factorAUsd(m, "BOB")).toBeCloseTo(0.143678, 6);
    expect(factorAUsd(m, "USD")).toBe(1);
    expect(() => factorAUsd(m, "EUR")).toThrow(/tasas/);
    expect(() => tasaUsdBob([{ name: "BOB", rate: 1 }])).toThrow(/USD y BOB/);
  });

  it("mapea estados y órdenes", () => {
    expect(estadoOrden("draft")).toBe("pending_payment");
    expect(estadoOrden("sale")).toBe("paid");
    expect(estadoOrden("cancel")).toBe("cancelled");
    expect(versionImagen("2026-12-01 10:20:30")).toBe("20261201102030");
    const o = mapearOrden(
      { id: 1, name: "S00001", state: "draft", amount_total: 10, currency_id: [2, "USD"], reference: false, partner_id: [3, "Ana"], date_order: "2026-12-15 10:00:00" },
      [{ name: "Chal\nColor: Negro", product_uom_qty: 1, price_unit: 10, price_subtotal: 10 }, { name: "Sección", product_uom_qty: 0, price_unit: 0, price_subtotal: 0, display_type: "line_section" }],
    );
    expect(o).toMatchObject({ ref: "S00001", paymentReference: null, lines: [{ name: "Chal", subtotal: 10 }] });
  });
});

describe("OdooCommerceProvider", () => {
  it("carga el catálogo filtrado por categoría raíz, con precios fijos en USD", async () => {
    const { c } = cliente("json2");
    const p = new OdooCommerceProvider(config(), c);
    const cat = await p.loadCatalog();
    expect(cat.categories.map((x) => [x.slug, x.parentSlug])).toEqual([
      ["mujer", null],
      ["carteras-y-billeteras", null],
      ["billeteras", "carteras-y-billeteras"],
    ]);
    expect(cat.products.map((x) => x.slug).sort()).toEqual(["billetera-onix", "chal-de-alpaca"]);
    const chal = cat.products.find((x) => x.slug === "chal-de-alpaca")!;
    expect(chal.type).toBe("variable");
    expect(chal.variants.map((v) => [v.attributes.Color, v.price])).toEqual([["beige", 100], ["negro", 105]]);
    expect([chal.price, chal.priceMax]).toEqual([100, 105]);
    expect(chal.images[0].src).toBe("/api/media/odoo/product.template/100/20261201102030/");
    expect(chal.shortDescription).toContain("&lt;100%&gt;");
    // Billetera: el ítem fijo exige cantidad mínima 5, así que se convierte desde BOB.
    const billetera = cat.products.find((x) => x.slug === "billetera-onix")!;
    expect(billetera.type).toBe("simple");
    expect(billetera.price).toBeCloseTo(32, 1);
    expect(billetera.categorySlugs).toEqual(["billeteras"]);
  });

  it("crea la orden, registra el QR y confirma el pago de forma idempotente", async () => {
    const { c, bd } = cliente("json2");
    const p = new OdooCommerceProvider(config(), c);
    const orden = await p.createOrder({
      quote: {
        lines: [{ productId: "100", variantId: "1002", sellableId: "1002", name: "Chal de Alpaca", optionsLabel: "Color: Negro", options: { Color: "negro" }, image: null, slug: "chal-de-alpaca", unitPrice: 105, quantity: 1, subtotal: 105 }],
        issues: [],
        subtotal: 105,
        shipping: { id: "la-paz", label: "Envío La Paz", price: 5 },
        total: 110,
      },
      customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000", address: "Av. Arce 1", city: "La Paz" },
    });
    expect(orden.ref).toMatch(/^S\d{5}$/);
    expect(orden.status).toBe("pending_payment");
    const so = bd["sale.order"][0];
    expect(so).toMatchObject({ origin: "walisuma.bo", pricelist_id: 7 });
    expect(bd["res.partner"].some((r) => r.email === "ana@ejemplo.bo")).toBe(true);
    expect(bd["sale.order.line"].map((l) => l.name)).toEqual(["Chal de Alpaca\nColor: Negro", "Envío: Envío La Paz"]);

    await p.attachPayment(orden.ref, { provider: "mock", transactionId: "TX1", amountBob: 765.6, rate: 6.96, rateDate: "2026-12-14" });
    expect((await p.getOrder(orden.ref))?.paymentReference).toBe("mock:TX1");
    expect(String(bd["mail.message"].at(-1)?.body)).toContain("tipo de cambio 6.96 (vigente al 2026-12-14)");

    const pagada = await p.markPaid(orden.ref, { provider: "mock", transactionId: "TX1", amountBob: 765.6, paidAt: "2026-12-15T10:05:00Z" });
    expect(pagada.status).toBe("paid");
    const notas = bd["mail.message"].length;
    await p.markPaid(orden.ref, { provider: "mock", transactionId: "TX1", paidAt: "2026-12-15T10:06:00Z" });
    expect(bd["mail.message"].length).toBe(notas);
    await expect(p.markPaid("S99999", { provider: "mock", transactionId: "x", paidAt: "" })).rejects.toThrow(/no encontrada/);
  });

  it("reutiliza el socio existente, exige producto de envío y crea leads", async () => {
    const { c, bd } = cliente("jsonrpc");
    const p = new OdooCommerceProvider(config({ ODOO_PROTOCOL: "jsonrpc", ODOO_LOGIN: "api@walisuma.bo", ODOO_SHIPPING_PRODUCT_ID: "" }), c);
    const base = { lines: [], issues: [], subtotal: 0, total: 5 };
    await expect(
      p.createOrder({ quote: { ...base, shipping: { id: "x", label: "x", price: 5 } }, customer: { name: "cliente existente", email: "CLIENTE@ejemplo.bo", phone: "1" } }),
    ).rejects.toThrow(/ODOO_SHIPPING_PRODUCT_ID/);
    expect(bd["res.partner"]).toHaveLength(1);
    await p.createLead({ name: "Productor", email: "p@ejemplo.bo", subject: "Quiero vender", message: "Tejidos" });
    expect(bd["crm.lead"][0]).toMatchObject({ name: "Web: Quiero vender", contact_name: "Productor" });
  });

  describe.each(["json2", "jsonrpc"] as const)("contacto del comprador (%s)", (protocolo) => {
    type Contacto = { id: number; name: string; email: string | false; phone?: string };
    type Comprador = { name?: string; email?: string; phone?: string; documentId?: string };
    const comprar = async (contactos: Contacto[], comprador: Comprador = {}, fallar?: (m: string, me: string) => boolean) => {
      const { c, bd } = cliente(protocolo, undefined, fallar);
      bd["res.partner"] = contactos.map((x) => ({ ...x }));
      const p = new OdooCommerceProvider(config(), c);
      const orden = await p.createOrder({
        quote: { lines: [], issues: [], subtotal: 0, shipping: null, total: 0 },
        customer: { name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000", ...comprador },
      });
      const so = bd["sale.order"][0];
      return {
        p,
        orden,
        so,
        socio: (so.partner_id as [number, string])[0],
        contactos: bd["res.partner"],
        notas: (bd["mail.message"] ?? []).map((m) => String(m.body)),
        correo: await p.getCustomerEmail(orden.ref),
      };
    };

    it.each(["ana_perez@ejemplo.bo", "____@ejemplo.bo", "%@ejemplo.bo"])("%s no trae el contacto de otro correo, aunque se llamen igual", async (email) => {
      const r = await comprar(
        [
          { id: 60, name: "Ana Pérez", email: "anaxperez@ejemplo.bo" },
          { id: 61, name: "Ana Pérez", email: "luis@ejemplo.bo" },
        ],
        { email },
      );
      expect([60, 61]).not.toContain(r.socio);
      expect(r.contactos).toHaveLength(3);
      expect(r.correo).toBe(email);
    });

    it("encuentra el correo exacto con «_», sin distinguir mayúsculas y aunque un parecido esté antes", async () => {
      const r = await comprar(
        [
          { id: 60, name: "Ana Pérez", email: "anaxperez@ejemplo.bo" },
          { id: 61, name: "Ana Pérez", email: "Ana_Perez@ejemplo.BO" },
        ],
        { email: "ANA_Perez@Ejemplo.bo" },
      );
      expect(r.socio).toBe(61);
      expect(r.contactos).toHaveLength(2);
    });

    it("con el correo de otro cliente crea otra ficha y nunca muestra el nombre ajeno", async () => {
      const r = await comprar([{ id: 60, name: "Luisa Mamani", email: "ana@ejemplo.bo", phone: "777" }]);
      expect(r.socio).not.toBe(60);
      expect(r.contactos).toHaveLength(2);
      expect(r.contactos[0]).toEqual({ id: 60, name: "Luisa Mamani", email: "ana@ejemplo.bo", phone: "777" });
      expect(r.contactos[1]).toMatchObject({ name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "+591 70000000" });
      expect(r.orden.customer.name).toBe("Ana Pérez");
      const leida = (await r.p.getOrder(r.orden.ref))!;
      expect(JSON.stringify(resumenPublico({ orden: leida, pago: null }))).not.toContain("Luisa");
    });

    it.each(["ANA PEREZ", "  ana   pérez ", "Ana Pe\u0301rez"])("reutiliza la ficha si el nombre solo cambia en mayúsculas, tildes o espacios: «%s»", async (name) => {
      const r = await comprar([{ id: 60, name: "Ana Pérez", email: "ana@ejemplo.bo" }], { name });
      expect(r.socio).toBe(60);
      expect(r.contactos).toHaveLength(1);
    });

    it.each(["Ana", "Ana Pérez Rojas", "Pérez Ana"])("un nombre parecido no alcanza: «%s»", async (name) => {
      expect((await comprar([{ id: 60, name: "Ana Pérez", email: "ana@ejemplo.bo" }], { name })).socio).not.toBe(60);
    });

    it("un nombre hecho solo de tildes no toma una ficha sin nombre", async () => {
      expect((await comprar([{ id: 60, name: "", email: "ana@ejemplo.bo" }], { name: "\u0301\u0301\u0301" })).socio).not.toBe(60);
    });

    it("con varias fichas del mismo correo usa la que coincide en nombre; si hay dos, la más antigua", async () => {
      const fichas = [
        { id: 73, name: "Ana Pérez", email: "ana@ejemplo.bo" },
        { id: 70, name: "Luisa Mamani", email: "ana@ejemplo.bo" },
        { id: 72, name: "ana perez", email: "ANA@ejemplo.bo" },
      ];
      expect((await comprar(fichas)).socio).toBe(72);
      expect((await comprar([...fichas].reverse())).socio).toBe(72);
    });

    it("si la ficha guarda varios correos, a la pasarela solo va el del comprador", async () => {
      const r = await comprar([{ id: 60, name: "Ana Pérez", email: '"Ana" <Ana@ejemplo.bo>, luis@ejemplo.bo' }]);
      expect(r).toMatchObject({ socio: 60, correo: "ana@ejemplo.bo" });
    });

    it("anota el teléfono y el documento en una nota interna, no en lo que ve el cliente", async () => {
      const r = await comprar([{ id: 60, name: "Ana Pérez", email: "ana@ejemplo.bo", phone: "777" }], { phone: "+591 71112222", documentId: "4567890 LP" });
      expect(r.contactos[0].phone).toBe("777");
      expect(r.notas).toEqual(["Datos de esta compra — teléfono: +591 71112222 — documento: 4567890 LP"]);
      // `note` sale impreso en la cotización y en el portal de Odoo.
      const visible = JSON.stringify([r.so.note, r.orden, await r.p.getOrder(r.orden.ref), resumenPublico({ orden: r.orden, pago: null })]);
      expect(visible).not.toMatch(/71112222|4567890/);
    });

    it.each([
      ["[revisar:mock:T1]", "revisarmockT1"],
      ["&#91;revisar:x&#93;", "91revisarx93"],
      ["1234567-1Ñ/LP.", "1234567-1Ñ/LP."],
    ])("el documento no puede imitar las marcas de pago de las notas: «%s»", async (documentId, anotado) => {
      const r = await comprar([], { documentId });
      expect(r.notas).toEqual([`Datos de esta compra — teléfono: +591 70000000 — documento: ${anotado}`]);
    });

    it("si la nota falla, el pedido sigue y el registro no lleva el teléfono ni el documento", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const r = await comprar([], { phone: "+591 71112222", documentId: "4567890" }, (_m, me) => me === "message_post");
      const registro = JSON.stringify(warn.mock.calls);
      warn.mockRestore();
      expect(r.orden.status).toBe("pending_payment");
      expect(registro).toContain("No se pudo registrar la nota en Odoo");
      expect(registro).toContain(r.orden.ref);
      expect(registro).not.toMatch(/71112222|4567890/);
    });
  });

  it("obtiene la tasa desde Odoo o fija según configuración, y lee imágenes", async () => {
    const bd = bdEjemplo();
    bd["product.template"][0].image_1024 = Buffer.from("imagen").toString("base64");
    const { c } = cliente("json2", bd);
    expect((await new OdooCommerceProvider(config(), c, () => new Date("2026-12-15T15:00:00Z")).getExchangeRate()).usdToBob).toBeCloseTo(6.96, 2);
    expect((await new OdooCommerceProvider(config({ EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.97" }), c).getExchangeRate()).usdToBob).toBe(6.97);
    const p = new OdooCommerceProvider(config(), c);
    expect((await p.imagen("product.template", 100, "image_1024"))?.toString()).toBe("imagen");
    expect(await p.imagen("product.template", 101, "image_1024")).toBeNull();
  });

  it("tolera la falla del registro en el chatter", async () => {
    const bd = bdEjemplo();
    bd["sale.order"].push({ id: 9, name: "S00009", state: "draft", origin: "walisuma.bo", amount_total: 1, currency_id: [2, "USD"], reference: false, partner_id: [50, "x"], date_order: "2026-12-15 10:00:00" });
    const { c } = cliente("json2", bd, (m, me) => me === "message_post");
    const p = new OdooCommerceProvider(config(), c);
    await expect(p.attachPayment("S00009", { provider: "mock", transactionId: "T", amountBob: 7, rate: 6.96 })).resolves.toBeUndefined();
  });
});
