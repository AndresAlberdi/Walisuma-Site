import "server-only";
import { guardarYAvisar } from "../alertas";
import type { Config } from "../config";
import type {
  Catalog,
  CommerceProvider,
  CreateOrderInput,
  ExchangeRate,
  LeadInput,
  LimpiezaPedidos,
  MotivoRevision,
  Order,
  PaymentRecord,
  PagoConfirmado,
  PagoSinAplicar,
  PedidoSinPagar,
  RastroCobro,
} from "../commerce/types";
import { fechaBolivia, vigenciaTasa } from "../currency";
import { registrar } from "../http";
import { OdooClient, OdooError } from "./client";
import {
  mapearCatalogo,
  mapearOrden,
  tasaUsdBob,
  urlImagenOdoo,
  versionImagen,
  type CategoriaOdoo,
  type ItemListaPrecios,
  type LineaOrdenOdoo,
  type MonedaOdoo,
  type OrdenOdoo,
  type PlantillaOdoo,
  type ValorAtributoOdoo,
  type VarianteOdoo,
} from "./mapeo";
import { imagenCategoriaLocal } from "../commerce/seed-provider";

const ORIGEN = "walisuma.bo";

const MOTIVOS: Record<MotivoRevision, string> = {
  orden_anulada: "la orden está anulada y tiene un pago recibido",
  orden_ya_confirmada: "pago recibido con la orden ya confirmada, sin registro previo",
  no_vigente: "pago recibido por un cobro que no es el vigente de la orden",
  monto_distinto: "el monto pagado no es el solicitado",
};

type RefPago = { provider: string; transactionId: string };
/** Marcas que identifican en las notas de la orden un pago aplicado y uno por revisar: evitan repetirlos. */
const marcaPago = (p: RefPago) => `[pago:${p.provider}:${p.transactionId}]`;
const MARCA_REVISION = "[revisar:";
const marcaRevision = (p: RefPago) => `${MARCA_REVISION}${p.provider}:${p.transactionId}]`;

/** Cuánto esperar a que otra solicitud termine de anotar el pago que acaba de confirmar la orden. */
const ESPERA_NOTA_MS = 1500;
const MAX_REVISIONES_EN_MEMORIA = 1000;

const bs = (monto: number | undefined) => (monto == null ? "un monto no informado" : `Bs ${monto.toFixed(2)}`);

export function crearClienteOdoo(c: Config): OdooClient {
  return new OdooClient({
    url: c.ODOO_URL!,
    db: c.ODOO_DB!,
    apiKey: c.ODOO_API_KEY!,
    login: c.ODOO_LOGIN,
    protocol: c.ODOO_PROTOCOL,
    timeoutMs: c.ODOO_TIMEOUT_MS,
    context: { lang: "es_BO", ...(c.ODOO_COMPANY_ID ? { allowed_company_ids: [c.ODOO_COMPANY_ID] } : {}) },
  });
}

/** Tope de fichas leídas por correo. Se leen las más antiguas primero. */
const MAX_FICHAS_POR_CORREO = 200;

/** Sin mayúsculas, tildes ni espacios repetidos. */
const nombreComparable = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

const NOTA_COMPRA = "Datos de esta compra";
const NOTA_TARJETA = "Cobro con tarjeta emitido";
const NOTA_QR = "QR emitido";

/** El primer texto de una nota, hasta la siguiente etiqueta HTML. Solo para compararlo, no para mostrarlo. */
const primerTexto = (nota: string) => /^(?:\s*<[^>]*>)*([^<]*)/.exec(nota)![1].trim();

/** Lee el rastro de las notas que escribe este archivo: `NOTA_…`, `[pago:` y `[revisar:`. */
function leerRastro(referencia: string | null, notas: (string | false)[]): Pick<PedidoSinPagar, "rastro" | "cobrosQr"> {
  const cuerpos = notas.map((n) => n || "");
  const textos = cuerpos.map(primerTexto);
  const emitidos = textos.filter((t) => t.startsWith(NOTA_QR));
  const cobrosQr = emitidos.flatMap((t) => {
    const m = /^QR emitido \(([^)]+)\) .*transacción (\S+)$/.exec(t);
    return m ? [{ proveedor: m[1], tx: m[2] }] : [];
  });
  const rastro = (): RastroCobro => {
    // Las marcas van al final: se buscan en la nota entera.
    if (cuerpos.some((c) => c.includes(MARCA_REVISION) || c.includes("[pago:")) || textos.some((t) => t.startsWith("Pago QR confirmado"))) return "revisar";
    if (textos.some((t) => t.startsWith(NOTA_TARJETA))) return "tarjeta";
    if (cobrosQr.length < emitidos.length) return "desconocido";
    if (!referencia) return !emitidos.length && textos.some((t) => t.startsWith(NOTA_COMPRA)) ? "sin_cobro" : "desconocido";
    return cobrosQr.some((c) => `${c.proveedor}:${c.tx}` === referencia) ? "qr" : "desconocido";
  };
  return { rastro: rastro(), cobrosQr };
}

/** Pedidos web sin confirmar y sin cambios desde `hasta`. */
const vencidos = (hasta: Date) => [["origin", "=", ORIGEN], ["state", "in", ["draft", "sent"]], ["write_date", "<=", fechaOdoo(hasta)]];

/** Más pedidos vencidos que estos no se leen en un día. */
const MAX_VENCIDOS = 5000;
/** Tope de órdenes y de notas que lee `pagosAnotados`. Si se alcanza, falla. */
const MAX_LECTURA_PAGOS = 5000;

const fechaOdoo = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

const sinConfirmar = (estado: string) => estado === "draft" || estado === "sent";

export class OdooCommerceProvider implements CommerceProvider {
  readonly name = "odoo" as const;
  constructor(
    private readonly c: Config,
    private readonly odoo: OdooClient = crearClienteOdoo(c),
    private readonly reloj: () => Date = () => new Date(),
    private readonly esperar: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** Pagos por revisar ya anotados por esta instancia: freno si Odoo no deja leer las notas. */
  private readonly revisiones = new Set<string>();

  private async monedas(): Promise<MonedaOdoo[]> {
    return this.odoo.searchRead<MonedaOdoo>("res.currency", [], {
      fields: ["id", "name", "rate"],
      context: { active_test: false },
    });
  }

  async loadCatalog(): Promise<Catalog> {
    const c = this.c;
    const domCat = c.ODOO_CATEGORY_ROOT_ID ? [["id", "child_of", c.ODOO_CATEGORY_ROOT_ID], ["id", "!=", c.ODOO_CATEGORY_ROOT_ID]] : [];
    const publicas = c.ODOO_CATEGORY_MODEL === "product.public.category";
    const domPlantillas: unknown[] = [["sale_ok", "=", true]];
    if (c.ODOO_PUBLISHED_FIELD) domPlantillas.push([c.ODOO_PUBLISHED_FIELD, "=", true]);
    if (c.ODOO_CATEGORY_ROOT_ID) {
      domPlantillas.push([publicas ? "public_categ_ids" : "categ_id", "child_of", c.ODOO_CATEGORY_ROOT_ID]);
    }
    const camposPlantilla = [
      "name", "description_sale", "list_price", "currency_id", "product_variant_ids", "default_code", "write_date",
      publicas ? "public_categ_ids" : "categ_id",
      ...(c.ODOO_TRACK_STOCK ? ["qty_available"] : []),
      ...(c.ODOO_EXTRA_IMAGES ? ["product_template_image_ids"] : []),
    ];

    const [categorias, plantillas, monedas] = await Promise.all([
      this.odoo.searchRead<CategoriaOdoo & { write_date?: string }>(c.ODOO_CATEGORY_MODEL, domCat, {
        fields: ["name", "parent_id", ...(publicas ? ["write_date"] : [])],
        order: "id asc",
      }),
      this.odoo.searchRead<PlantillaOdoo>("product.template", domPlantillas, { fields: camposPlantilla, order: "id desc" }),
      this.monedas(),
    ]);
    const idsPlantillas = plantillas.map((p) => p.id);
    const [variantes, valores, lista] = await Promise.all([
      this.odoo.searchRead<VarianteOdoo>("product.product", [["product_tmpl_id", "in", idsPlantillas], ["sale_ok", "=", true]], {
        fields: ["product_tmpl_id", "default_code", "lst_price", "product_template_attribute_value_ids", ...(c.ODOO_TRACK_STOCK ? ["qty_available"] : [])],
      }),
      this.odoo.searchRead<ValorAtributoOdoo>("product.template.attribute.value", [["product_tmpl_id", "in", idsPlantillas]], {
        fields: ["name", "attribute_id", "product_tmpl_id"],
      }),
      this.listaPrecios(),
    ]);

    const imagenesExtra: Record<number, number[]> = {};
    if (c.ODOO_EXTRA_IMAGES) for (const p of plantillas) imagenesExtra[p.id] = p.product_template_image_ids ?? [];

    return mapearCatalogo(categorias, plantillas, variantes, valores, {
      monedas,
      monedaListaPrecios: lista?.moneda,
      itemsListaPrecios: lista?.items,
      controlarStock: Boolean(c.ODOO_TRACK_STOCK),
      categoriasPublicas: publicas,
      imagenesExtra,
      imagenCategoria: (cat, slug) => {
        const local = imagenCategoriaLocal(slug);
        if (local) return local;
        const wd = (cat as CategoriaOdoo & { write_date?: string }).write_date;
        return publicas && wd ? urlImagenOdoo("product.public.category", cat.id, versionImagen(wd)) : null;
      },
    });
  }

  private async listaPrecios(): Promise<{ moneda: string; items: ItemListaPrecios[] } | null> {
    const id = this.c.ODOO_PRICELIST_ID;
    if (!id) return null;
    const [lista] = await this.odoo.read<{ currency_id: [number, string] }>("product.pricelist", [id], ["currency_id"]);
    if (!lista) throw new OdooError(`La lista de precios ${id} no existe`);
    const items = await this.odoo.searchRead<ItemListaPrecios>(
      "product.pricelist.item",
      [["pricelist_id", "=", id], ["compute_price", "=", "fixed"], ["applied_on", "in", ["0_product_variant", "1_product"]]],
      { fields: ["applied_on", "product_tmpl_id", "product_id", "fixed_price", "min_quantity", "date_start", "date_end"] },
    );
    return { moneda: lista.currency_id[1], items };
  }

  async getExchangeRate(): Promise<ExchangeRate> {
    const ahora = this.reloj();
    if (this.c.exchangeRateSource === "fixed") {
      return { usdToBob: this.c.EXCHANGE_RATE_USD_BOB, source: "fixed", at: ahora.toISOString(), effectiveDate: null, stale: false };
    }
    const monedas = await this.monedas();
    const tasas = await this.ultimasTasas(monedas, ahora);
    // Sin tasas registradas se conserva el valor de res.currency solo para informar; queda vencida.
    const usdToBob = tasas ? tasas.usdToBob : tasaUsdBob(monedas);
    const effectiveDate = tasas?.fecha ?? null;
    const { antiguedadDias, vencida } = vigenciaTasa(effectiveDate, ahora, this.c.EXCHANGE_RATE_MAX_AGE_DAYS);
    if (vencida) {
      console.warn(JSON.stringify({ severity: "WARNING", message: "Tipo de cambio de Odoo vencido", effectiveDate, antiguedadDias, maxDias: this.c.EXCHANGE_RATE_MAX_AGE_DAYS }));
    }
    return { usdToBob, source: "odoo", at: ahora.toISOString(), effectiveDate, stale: vencida };
  }

  /**
   * Valor y fecha de vigencia salen de los mismos registros `res.currency.rate`: la última tasa
   * de USD y de BOB con fecha ≤ hoy en Bolivia (con ODOO_COMPANY_ID, de esa compañía o
   * compartida). No se usa el campo calculado `res.currency.rate`, que Odoo evalúa con la
   * fecha y la compañía del usuario técnico (en UTC, por la noche ya sería «mañana» y se
   * cobraría el TCO publicado la víspera). La moneda sin tasas (la de la compañía) vale 1.
   * La fecha informada es la más antigua de las dos: la tasa es tan reciente como su parte
   * más vieja. Devuelve null si ninguna de las dos tiene tasas.
   */
  private async ultimasTasas(monedas: MonedaOdoo[], ahora: Date): Promise<{ usdToBob: number; fecha: string } | null> {
    const hoy = fechaBolivia(ahora);
    const ultima = async (codigo: "USD" | "BOB") => {
      const m = monedas.find((x) => x.name === codigo && typeof x.id === "number");
      if (!m) return null;
      const dominio: unknown[] = [["currency_id", "=", m.id], ["name", "<=", hoy]];
      if (this.c.ODOO_COMPANY_ID) dominio.push(["company_id", "in", [this.c.ODOO_COMPANY_ID, false]]);
      const [r] = await this.odoo.searchRead<{ name: string | false; rate: number }>("res.currency.rate", dominio, {
        fields: ["name", "rate"],
        order: "name desc",
        limit: 1,
      });
      return r && typeof r.name === "string" && r.rate > 0 ? { fecha: r.name.slice(0, 10), rate: r.rate } : null;
    };
    const [usd, bob] = await Promise.all([ultima("USD"), ultima("BOB")]);
    if (!usd && !bob) return null;
    const fechas = [usd?.fecha, bob?.fecha].filter((f): f is string => Boolean(f)).sort();
    return { usdToBob: (bob?.rate ?? 1) / (usd?.rate ?? 1), fecha: fechas[0] };
  }

  /**
   * Reutiliza un contacto solo si coinciden el correo y el nombre: así nadie ve el nombre de otro cliente ni
   * carga pedidos en su ficha. No use `=ilike` con lo que escribe el comprador: «_» y «%» son comodines.
   * `email_normalized` va en minúsculas para correos ASCII, los únicos que admite el formulario.
   */
  private async socio(input: CreateOrderInput["customer"]): Promise<number> {
    const fichas = await this.odoo.searchRead<{ id: number; name: string | false }>("res.partner", [["email_normalized", "=", input.email.toLowerCase()]], {
      fields: ["id", "name"],
      order: "id asc",
      limit: MAX_FICHAS_POR_CORREO,
    });
    const nombre = nombreComparable(input.name);
    const existente = nombre && fichas.find((f) => nombreComparable(f.name || "") === nombre);
    if (existente) return existente.id;
    return this.odoo.create("res.partner", {
      name: input.name,
      email: input.email,
      phone: input.phone,
      street: input.address || false,
      city: input.city || false,
      vat: input.documentId || false,
      comment: `Cliente creado desde ${ORIGEN}`,
    });
  }

  async createOrder({ quote, customer }: CreateOrderInput): Promise<Order> {
    const partnerId = await this.socio(customer);
    const lineas: unknown[] = quote.lines.map((l) => [
      0,
      0,
      {
        product_id: Number(l.sellableId),
        product_uom_qty: l.quantity,
        ...(l.optionsLabel ? { name: `${l.name}\n${l.optionsLabel}` } : {}),
      },
    ]);
    if (quote.shipping && quote.shipping.price > 0) {
      if (!this.c.ODOO_SHIPPING_PRODUCT_ID) throw new OdooError("Falta ODOO_SHIPPING_PRODUCT_ID para cobrar el envío");
      lineas.push([0, 0, { product_id: this.c.ODOO_SHIPPING_PRODUCT_ID, product_uom_qty: 1, price_unit: quote.shipping.price, name: `Envío: ${quote.shipping.label}` }]);
    }
    const notas = [
      `Pedido web ${ORIGEN}`,
      quote.shipping ? `Entrega: ${quote.shipping.label}` : null,
      customer.address ? `Dirección: ${customer.address}${customer.city ? `, ${customer.city}` : ""}` : null,
      customer.notes ? `Notas del cliente: ${customer.notes}` : null,
    ].filter(Boolean);
    const id = await this.odoo.create("sale.order", {
      partner_id: partnerId,
      origin: ORIGEN,
      ...(this.c.ODOO_PRICELIST_ID ? { pricelist_id: this.c.ODOO_PRICELIST_ID } : {}),
      note: notas.join("\n"),
      order_line: lineas,
    });
    const orden = await this.leerOrden([["id", "=", id]], customer.email);
    if (!orden) throw new OdooError("La orden creada no pudo leerse");
    // En una nota interna: `note` sale impreso en la cotización y en el portal. El documento lleva solo
    // letras, números y «. / -», para que nadie imite las marcas de pago ni inserte HTML.
    const documento = customer.documentId?.replace(/[^\p{L}\p{N} ./-]/gu, "").trim();
    await this.nota(id, `${NOTA_COMPRA} — teléfono: ${customer.phone}${documento ? ` — documento: ${documento}` : ""}`, "WARNING", { ref: orden.ref });
    return orden;
  }

  async contarPendientes(desde: Date, maximo: number): Promise<number> {
    const filas = await this.odoo.searchRead<{ id: number }>(
      "sale.order",
      // `write_date` no sirve: cambia con cada QR y el pedido seguiría contando.
      [["origin", "=", ORIGEN], ["state", "in", ["draft", "sent"]], ["create_date", ">=", fechaOdoo(desde)]],
      { fields: ["id"], limit: maximo },
    );
    // Una respuesta anómala no es «cero pedidos».
    if (!Array.isArray(filas)) throw new OdooError("Odoo no devolvió la lista de pedidos");
    return filas.length;
  }

  private async leerOrden(dominio: unknown[], email = ""): Promise<Order | null> {
    const [o] = await this.odoo.searchRead<OrdenOdoo>("sale.order", dominio, {
      fields: ["name", "state", "amount_total", "currency_id", "reference", "partner_id", "date_order"],
      limit: 1,
    });
    if (!o) return null;
    const lineas = await this.odoo.searchRead<LineaOrdenOdoo>("sale.order.line", [["order_id", "=", o.id]], {
      fields: ["name", "product_uom_qty", "price_unit", "price_subtotal", "display_type"],
    });
    return mapearOrden(o, lineas, email);
  }

  getOrder(ref: string): Promise<Order | null> {
    return this.leerOrden([["name", "=", ref], ["origin", "=", ORIGEN]]);
  }

  async getCustomerEmail(ref: string): Promise<string | null> {
    const [o] = await this.odoo.searchRead<Pick<OrdenOdoo, "partner_id">>("sale.order", [["name", "=", ref], ["origin", "=", ORIGEN]], { fields: ["partner_id"], limit: 1 });
    if (!o || !Array.isArray(o.partner_id)) return null;
    const [p] = await this.odoo.read<{ email_normalized: string | false }>("res.partner", [o.partner_id[0]], ["email_normalized"]);
    return p?.email_normalized || null;
  }

  private async idOrden(ref: string): Promise<{ id: number; state: string }> {
    const [o] = await this.odoo.searchRead<{ id: number; state: string }>("sale.order", [["name", "=", ref], ["origin", "=", ORIGEN]], {
      fields: ["id", "state"],
      limit: 1,
    });
    if (!o) throw new OdooError(`Orden ${ref} no encontrada`, 404);
    return o;
  }

  private async publicarNota(id: number, cuerpo: string) {
    await this.odoo.call("sale.order", "message_post", { ids: [id], kwargs: { body: cuerpo } });
  }

  private async nota(id: number, cuerpo: string, severity: "WARNING" | "ERROR" = "WARNING", datos: Record<string, unknown> = {}) {
    try {
      await this.publicarNota(id, cuerpo);
    } catch (e) {
      // El registro en el chatter es informativo: su falla no debe impedir el cobro.
      console.warn(JSON.stringify({ severity, message: "No se pudo registrar la nota en Odoo", orden: id, ...datos, error: (e as Error).message }));
    }
  }

  async attachPayment(ref: string, p: PaymentRecord): Promise<void> {
    const o = await this.idOrden(ref);
    const texto = `${p.medio === "card" ? NOTA_TARJETA : NOTA_QR} (${p.provider}) por Bs ${p.amountBob.toFixed(2)} — tipo de cambio ${p.rate}${p.rateDate ? ` (vigente al ${p.rateDate})` : ""} — transacción ${p.transactionId}`;
    // Al pasar a QR, esta nota es lo único que dice que hubo un enlace de tarjeta, que no se puede anular.
    // Va antes y es obligatoria: si falla, el sitio no entrega el enlace al comprador.
    if (p.medio === "card") {
      await this.publicarNota(o.id, texto).catch((e: Error) => {
        console.warn(JSON.stringify({ severity: "ERROR", message: "Cobro con tarjeta creado, pero sin anotar ni entregar", ref, proveedor: p.provider, tx: p.transactionId }));
        throw e;
      });
    }
    await this.odoo.write("sale.order", [o.id], { reference: `${p.provider}:${p.transactionId}` });
    if (p.medio !== "card") await this.nota(o.id, texto);
  }

  async markPaid(ref: string, p: PagoConfirmado): Promise<Order> {
    let o = await this.idOrden(ref);
    let confirmada = false;
    if (sinConfirmar(o.state)) {
      try {
        await this.odoo.call("sale.order", "action_confirm", { ids: [o.id] });
        confirmada = true;
      } catch (e) {
        // Dos solicitudes a la vez: Odoo rechaza la segunda. Si la orden ya cambió, no es una falla.
        o = await this.idOrden(ref);
        if (sinConfirmar(o.state)) throw e;
      }
    }
    if (confirmada) {
      await this.nota(o.id, `${p.medio === "card" ? "Pago con tarjeta confirmado" : "Pago QR confirmado"} (${p.provider})${p.amountBob != null ? ` por Bs ${p.amountBob.toFixed(2)}` : ""} — transacción ${p.transactionId} — ${p.paidAt} ${marcaPago(p)}`, "ERROR", { ref, proveedor: p.provider, tx: p.transactionId });
    } else if (o.state !== "cancel") {
      // Otra persona u otro cobro la confirmó entre la lectura y este paso.
      await guardarYAvisar({ ref, proveedor: p.provider, tx: p.transactionId, motivo: "orden_ya_confirmada" }, () =>
        this.recordUnmatchedPayment(ref, { ...p, reason: "orden_ya_confirmada" }),
      );
    }
    const orden = await this.getOrder(ref);
    if (!orden) throw new OdooError(`Orden ${ref} no encontrada`, 404);
    return orden;
  }

  /**
   * ¿Ya está anotado este pago? El que confirmó la orden no se repite como «ya confirmada» ni «no
   * vigente», pero sí se avisa, una vez, si después la orden se anuló: ese dinero hay que devolverlo.
   * Ante la duda responde que no: repetir una nota es mejor que perder un pago.
   */
  private async pagoAnotado(id: number, p: PagoSinAplicar): Promise<boolean> {
    let notas: string[];
    try {
      const filas = await this.odoo.searchRead<{ body: string | false }>(
        "mail.message",
        [["model", "=", "sale.order"], ["res_id", "=", id], ["body", "like", p.transactionId]],
        { fields: ["body"] },
      );
      notas = filas.map((n) => n.body || "");
    } catch (e) {
      console.warn(JSON.stringify({ severity: "WARNING", message: "No se pudieron leer las notas de la orden en Odoo", error: (e as Error).message }));
      return false;
    }
    // La comparación exacta se hace aquí: en `like`, «_» es un comodín.
    if (notas.some((n) => n.includes(marcaRevision(p)))) return true;
    if (p.reason !== "orden_ya_confirmada" && p.reason !== "no_vigente") return false;
    // Las notas anteriores a la marca solo dicen «Pago QR confirmado (…) … transacción <id> — …».
    const anterior = `transacción ${p.transactionId} `;
    return notas.some((n) => n.includes(marcaPago(p)) || (n.includes(`Pago QR confirmado (${p.provider})`) && n.includes(anterior)));
  }

  async recordUnmatchedPayment(ref: string, p: PagoSinAplicar): Promise<boolean> {
    const o = await this.idOrden(ref);
    const clave = `${o.id}${marcaRevision(p)}`;
    if (this.revisiones.has(clave) || (await this.pagoAnotado(o.id, p))) return false;
    if (p.reason === "orden_ya_confirmada") {
      // Quizá otra solicitud confirmó la orden con este mismo pago y aún no escribió su nota.
      await this.esperar(ESPERA_NOTA_MS);
      if (await this.pagoAnotado(o.id, p)) return false;
    }
    const solicitado = p.amountBob === p.requestedBob || p.requestedBob == null ? "" : ` (solicitado: ${bs(p.requestedBob)})`;
    await this.publicarNota(
      o.id,
      `REVISAR: ${MOTIVOS[p.reason]}. ${bs(p.amountBob)}${solicitado} por ${p.medio === "card" ? "tarjeta" : "QR"} (${p.provider}) — transacción ${p.transactionId}${p.paidAt ? ` — ${p.paidAt}` : ""} ${marcaRevision(p)}`,
    );
    if (this.revisiones.size >= MAX_REVISIONES_EN_MEMORIA) this.revisiones.clear();
    this.revisiones.add(clave);
    return true;
  }

  async contarPagosPorRevisar(desde: Date): Promise<number> {
    const notas = await this.odoo.searchRead(
      "mail.message",
      // Odoo guarda las fechas en UTC, sin zona.
      [["model", "=", "sale.order"], ["date", ">=", fechaOdoo(desde)], ["body", "like", MARCA_REVISION]],
      { fields: ["id"], limit: 1000 },
    );
    // Una respuesta anómala no es «cero pagos».
    if (!Array.isArray(notas)) throw new OdooError("Odoo no devolvió la lista de notas");
    return notas.length;
  }

  async pagosAnotados(provider: string, pagos: { ref: string; transactionId: string }[]): Promise<Set<string>> {
    const anotados = new Set<string>();
    if (!pagos.length) return anotados;
    const completa = <T>(filas: T[]): T[] => {
      if (!Array.isArray(filas)) throw new OdooError("Odoo no devolvió la lista pedida");
      if (filas.length >= MAX_LECTURA_PAGOS) throw new OdooError("Hay más pagos anotados de los que se pueden leer de una vez");
      return filas;
    };
    const ordenes = completa(
      await this.odoo.searchRead<{ id: number; name: string; state: string }>(
        "sale.order",
        [["name", "in", [...new Set(pagos.map((p) => p.ref))]], ["origin", "=", ORIGEN]],
        { fields: ["name", "state"], limit: MAX_LECTURA_PAGOS },
      ),
    );
    if (!ordenes.length) return anotados;
    const notas = completa(
      await this.odoo.searchRead<{ res_id: number; body: string | false }>(
        "mail.message",
        // Sirve para las dos marcas. La comparación exacta se hace abajo.
        [["model", "=", "sale.order"], ["res_id", "in", ordenes.map((o) => o.id)], ["body", "like", `:${provider}:`]],
        { fields: ["res_id", "body"], limit: MAX_LECTURA_PAGOS },
      ),
    );
    const ordenesDe = Map.groupBy(ordenes, (o) => o.name);
    const notasDe = Map.groupBy(notas, (n) => n.res_id);
    for (const { ref, transactionId } of pagos) {
      const [orden, otra] = ordenesDe.get(ref) ?? [];
      if (!orden || otra) continue;
      const p = { provider, transactionId };
      const tiene = (marca: string) => (notasDe.get(orden.id) ?? []).some((n) => (n.body || "").includes(marca));
      const confirmada = !sinConfirmar(orden.state) && orden.state !== "cancel";
      if (tiene(marcaRevision(p)) || (confirmada && tiene(marcaPago(p)))) anotados.add(transactionId);
    }
    return anotados;
  }

  private async notasDe(ids: number[]): Promise<{ res_id: number; body: string | false }[]> {
    const notas = await this.odoo.searchRead<{ res_id: number; body: string | false }>(
      "mail.message",
      [["model", "=", "sale.order"], ["res_id", "in", ids]],
      { fields: ["res_id", "body"] },
    );
    if (!Array.isArray(notas)) throw new OdooError("Odoo no devolvió la lista de notas");
    return notas;
  }

  readonly limpieza: LimpiezaPedidos = {
    pedidosSinPagar: async (hasta) => {
      const filas = await this.odoo.searchRead<{ id: number }>(
        "sale.order",
        vencidos(hasta),
        { fields: ["id"], order: "id asc", limit: MAX_VENCIDOS },
      );
      if (!Array.isArray(filas)) throw new OdooError("Odoo no devolvió la lista de pedidos");
      if (filas.length === MAX_VENCIDOS) registrar("WARNING", "Hay más pedidos vencidos de los que la limpieza lee en un día", { leidos: MAX_VENCIDOS });
      return filas.map((f) => f.id);
    },
    leer: async (ids, hasta) => {
      const ordenes = await this.odoo.searchRead<{ id: number; name: string; reference: string | false }>(
        "sale.order",
        [["id", "in", ids], ...vencidos(hasta)],
        { fields: ["name", "reference"] },
      );
      if (!Array.isArray(ordenes)) throw new OdooError("Odoo no devolvió la lista de pedidos");
      const notas = await this.notasDe(ids);
      return ordenes.map((o) => {
        const paymentReference = o.reference || null;
        return { id: o.id, ref: o.name, paymentReference, ...leerRastro(paymentReference, notas.filter((n) => n.res_id === o.id).map((n) => n.body)) };
      });
    },
    anular: async ({ id, paymentReference }) => {
      const { rastro } = leerRastro(paymentReference, (await this.notasDe([id])).map((n) => n.body));
      const estado = async () => (await this.odoo.read<{ state: string; reference: string | false }>("sale.order", [id], ["state", "reference"]))[0];
      const o = await estado();
      if (!o || !sinConfirmar(o.state) || (o.reference || null) !== paymentReference || (rastro !== "qr" && rastro !== "sin_cobro")) return "cambio";
      try {
        await this.odoo.call("sale.order", "action_cancel", { ids: [id] });
      } catch (e) {
        // Con nombre, el error lo respondió Odoo (p. ej. orden bloqueada). Sin él, pudo haberla anulado igual.
        if (e instanceof OdooError && e.odooName) return "rechazado";
        throw e;
      }
      if ((await estado())?.state !== "cancel") return "rechazado";
      await this.nota(id, "Pedido anulado por la limpieza diaria: venció el plazo y no constaba ningún pago");
      return "anulado";
    },
  };

  async createLead(l: LeadInput): Promise<void> {
    await this.odoo.create(this.c.ODOO_LEAD_MODEL, {
      name: `Web: ${l.subject}`,
      contact_name: l.name,
      email_from: l.email,
      phone: l.phone || false,
      description: l.message,
    });
  }

  /** Imagen binaria (base64) de un registro, para el proxy de medios. */
  async imagen(modelo: string, id: number, campo: string): Promise<Buffer | null> {
    const [r] = await this.odoo.read<Record<string, string | false>>(modelo, [id], [campo]);
    const b64 = r?.[campo];
    return b64 ? Buffer.from(b64, "base64") : null;
  }
}
