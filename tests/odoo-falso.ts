/**
 * Odoo falso en memoria para pruebas: atiende /json/2/<modelo>/<método> y /jsonrpc
 * con un subconjunto de dominios (=, !=, in, <=, >=, like, =ilike, child_of), orden por un campo y métodos
 * (search_read, search_count, read, fields_get, has_access, has_group, context_get, create, write, action_confirm,
 * action_cancel, message_post).
 */

type Registro = Record<string, unknown> & { id: number };
export type Bd = Record<string, Registro[]>;

export interface Llamada {
  via: "json2" | "jsonrpc";
  model: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

const valorCampo = (v: unknown) => (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" ? v[0] : v);

/** Como Odoo: en `like` y `=ilike`, «_» es cualquier carácter y «%» cualquier texto; «\» los escapa. */
function patronLike(valor: string): string {
  return valor.replace(/\\([\s\S])|[\s\S]/g, (c, escapado?: string) => {
    if (!escapado && c === "%") return "[\\s\\S]*";
    if (!escapado && c === "_") return "[\\s\\S]";
    return (escapado ?? c).replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  });
}

/** Como el campo calculado `email_normalized` de Odoo 19, aproximado: el primer correo del texto, en minúsculas. */
const correoNormalizado = (v: unknown) => String(v || "").match(/[^\s<>,;"]+@[^\s<>,;"]+/)?.[0].toLowerCase() ?? false;

const leerCampo = (modelo: string, r: Registro, campo: string) =>
  modelo === "res.partner" && campo === "email_normalized" && !("email_normalized" in r) ? correoNormalizado(r.email) : r[campo];

function ancestros(bd: Bd, modelo: string, id: number): number[] {
  const res: number[] = [];
  let actual = bd[modelo]?.find((r) => r.id === id);
  while (actual) {
    res.push(actual.id);
    const padre = valorCampo(actual.parent_id);
    actual = typeof padre === "number" ? bd[modelo].find((r) => r.id === padre) : undefined;
  }
  return res;
}

function cumple(bd: Bd, modelo: string, r: Registro, dominio: unknown[]): boolean {
  return dominio.every((cond) => {
    const [campo, op, valor] = cond as [string, string, unknown];
    const v = campo === "id" ? r.id : valorCampo(leerCampo(modelo, r, campo));
    switch (op) {
      case "=":
        return v === valor;
      case "!=":
        return v !== valor;
      case "in":
        return Array.isArray(v) ? v.some((x) => (valor as unknown[]).includes(x)) : (valor as unknown[]).includes(v);
      case "<=":
        return v !== false && v != null && (v as string | number) <= (valor as string | number);
      case ">=":
        return v !== false && v != null && (v as string | number) >= (valor as string | number);
      case "like":
        return new RegExp(patronLike(String(valor))).test(String(v || ""));
      case "=ilike":
        return new RegExp(`^${patronLike(String(valor))}$`, "i").test(String(v || ""));
      case "child_of": {
        const mod = campo === "id" ? modelo : campo === "categ_id" ? "product.category" : "product.public.category";
        const ids = Array.isArray(v) ? v : [v];
        return ids.some((x) => typeof x === "number" && ancestros(bd, mod, x).includes(valor as number));
      }
      default:
        throw new Error(`Operador no soportado en el Odoo falso: ${op}`);
    }
  });
}

export interface OpcionesOdooFalso {
  fallar?: (model: string, method: string) => boolean;
  /** Operaciones que `has_access` niega al usuario. Por omisión, ninguna. */
  sinAcceso?: (model: string, operation: string, ids: number[]) => boolean;
  /** Grupos del usuario de la clave, que es el 2. */
  grupos?: string[];
}

export function crearOdooFalso(bd: Bd, opciones: OpcionesOdooFalso = {}) {
  const llamadas: Llamada[] = [];
  let secuencia = 1000;

  function ejecutar(model: string, method: string, ids: number[] | undefined, kw: Record<string, unknown>): unknown {
    if (opciones.fallar?.(model, method)) throw Object.assign(new Error("Acceso denegado"), { odooName: "odoo.exceptions.AccessError" });
    const tabla = (bd[model] ??= []);
    const proyectar = (r: Registro, campos?: string[]) =>
      campos ? Object.fromEntries([["id", r.id], ...campos.map((c) => [c, leerCampo(model, r, c) ?? false])]) : r;
    switch (method) {
      case "search_read": {
        let res = tabla.filter((r) => cumple(bd, model, r, (kw.domain as unknown[]) ?? []));
        if (kw.order) {
          const [campo, sentido] = String(kw.order).split(/\s+/);
          const signo = sentido?.toLowerCase() === "desc" ? -1 : 1;
          res = [...res].sort((a, b) => {
            const x = a[campo] as string | number;
            const y = b[campo] as string | number;
            return x === y ? 0 : x < y ? -signo : signo;
          });
        }
        if (kw.limit) res = res.slice(0, kw.limit as number);
        return res.map((r) => proyectar(r, kw.fields as string[]));
      }
      case "search_count":
        return tabla.filter((r) => cumple(bd, model, r, (kw.domain as unknown[]) ?? [])).length;
      case "fields_get":
        return Object.fromEntries(((kw.allfields as string[]) ?? []).map((c) => [c, { type: "char" }]));
      case "has_access":
        return !opciones.sinAcceso?.(model, kw.operation as string, ids ?? []);
      case "has_group":
        return (opciones.grupos ?? []).includes(kw.group_ext_id as string);
      case "context_get":
        return { lang: "es_BO", tz: "America/La_Paz", uid: 2 };
      case "read":
        return tabla.filter((r) => ids!.includes(r.id)).map((r) => proyectar(r, kw.fields as string[]));
      case "create": {
        const vals = (kw.vals_list as Record<string, unknown>[]) ?? [];
        return vals.map((v) => {
          const id = ++secuencia;
          const registro: Registro = { id, ...v };
          if (model === "sale.order") {
            const lineas = (v.order_line as [number, number, Record<string, unknown>][]) ?? [];
            registro.name = `S${String(id).padStart(5, "0")}`;
            registro.state = "draft";
            registro.date_order = "2026-12-15 10:00:00";
            registro.create_date = new Date().toISOString().slice(0, 19).replace("T", " ");
            registro.currency_id = [2, "USD"];
            registro.partner_id = [v.partner_id as number, (bd["res.partner"]?.find((p) => p.id === v.partner_id)?.name as string) ?? "Cliente"];
            let total = 0;
            for (const [, , l] of lineas) {
              const prod = bd["product.product"]?.find((p) => p.id === l.product_id);
              const precio = (l.price_unit as number) ?? (prod?.lst_price as number) ?? 0;
              total += precio * (l.product_uom_qty as number);
              (bd["sale.order.line"] ??= []).push({
                id: ++secuencia,
                order_id: [id, registro.name],
                name: (l.name as string) ?? (prod?.display_name as string) ?? "Producto",
                product_uom_qty: l.product_uom_qty,
                price_unit: precio,
                price_subtotal: precio * (l.product_uom_qty as number),
                display_type: false,
              });
            }
            registro.amount_total = total;
            delete registro.order_line;
          }
          tabla.push(registro);
          return id;
        });
      }
      case "write":
        tabla.filter((r) => ids!.includes(r.id)).forEach((r) => Object.assign(r, kw.vals));
        return true;
      case "action_confirm":
        // Como Odoo 19: solo se confirma un presupuesto.
        if (tabla.some((r) => ids!.includes(r.id) && r.state !== "draft" && r.state !== "sent")) throw new Error("La orden no está en un estado que se pueda confirmar");
        tabla.filter((r) => ids!.includes(r.id)).forEach((r) => (r.state = "sale"));
        return true;
      case "action_cancel":
        // Como Odoo 19: solo rechaza las bloqueadas; anula también una orden ya confirmada.
        if (tabla.some((r) => ids!.includes(r.id) && r.locked)) throw new Error("No se puede anular una orden bloqueada");
        tabla.filter((r) => ids!.includes(r.id)).forEach((r) => (r.state = "cancel"));
        return true;
      case "message_post":
        (bd["mail.message"] ??= []).push({ id: ++secuencia, model, res_id: ids![0], body: kw.body });
        return ++secuencia;
      default:
        throw new Error(`Método no soportado en el Odoo falso: ${method}`);
    }
  }

  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = JSON.parse(String(init?.body ?? "{}"));
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
    const m = u.match(/\/json\/2\/([^/]+)\/([^/]+)$/);
    if (m) {
      llamadas.push({ via: "json2", model: m[1], method: m[2], body, headers });
      if (headers.authorization !== "bearer clave-api-de-prueba-0123456789") return json({ name: "werkzeug.exceptions.Unauthorized", message: "Invalid apikey" }, 401);
      try {
        const { ids, ...kw } = body;
        const r = ejecutar(m[1], m[2], ids, kw);
        return json(m[2] === "create" ? r : r);
      } catch (e) {
        return json({ name: (e as { odooName?: string }).odooName ?? "odoo.exceptions.UserError", message: (e as Error).message }, 422);
      }
    }
    if (u.endsWith("/jsonrpc")) {
      const { service, method, args } = body.params;
      if (service === "common" && method === "authenticate") {
        llamadas.push({ via: "jsonrpc", model: "common", method, body, headers });
        return json({ jsonrpc: "2.0", id: body.id, result: args[2] === "clave-api-de-prueba-0123456789" ? 2 : false });
      }
      const [, , , model, metodo, posicionales, kwargs] = args;
      llamadas.push({ via: "jsonrpc", model, method: metodo, body, headers });
      try {
        let ids: number[] | undefined;
        const kw = { ...kwargs };
        if (metodo === "search_read") kw.domain = posicionales[0];
        else if (metodo === "create") kw.vals_list = Array.isArray(posicionales[0]) ? posicionales[0] : [posicionales[0]];
        else if (metodo === "write") {
          ids = posicionales[0];
          kw.vals = posicionales[1];
        } else ids = posicionales[0];
        let r = ejecutar(model, metodo, ids, kw);
        if (metodo === "create" && !Array.isArray(posicionales[0])) r = (r as number[])[0];
        return json({ jsonrpc: "2.0", id: body.id, result: r });
      } catch (e) {
        return json({ jsonrpc: "2.0", id: body.id, error: { message: "Odoo Server Error", data: { name: "odoo.exceptions.UserError", message: (e as Error).message } } });
      }
    }
    return json({ message: "no encontrado" }, 404);
  }) as typeof fetch;

  return { fetchImpl, llamadas, bd };
}

/** Base de datos de ejemplo: compañía en BOB, lista de precios en USD con precios fijos. */
export function bdEjemplo(): Bd {
  return {
    "res.currency": [
      { id: 1, name: "BOB", rate: 1 },
      { id: 2, name: "USD", rate: 0.143678 },
    ],
    // Una tasa por fecha de vigencia (la compañía está en BOB: solo el USD lleva tasas).
    "res.currency.rate": [
      { id: 1, currency_id: [2, "USD"], name: "2026-12-11", rate: 0.143472, company_id: false },
      { id: 2, currency_id: [2, "USD"], name: "2026-12-14", rate: 0.143678, company_id: false },
      { id: 3, currency_id: [2, "USD"], name: "2026-12-16", rate: 0.143884, company_id: false },
    ],
    "product.category": [
      { id: 1, name: "Todos", parent_id: false },
      { id: 10, name: "Web Walisuma", parent_id: [1, "Todos"] },
      { id: 11, name: "Mujer", parent_id: [10, "Web Walisuma"] },
      { id: 12, name: "Carteras y billeteras", parent_id: [10, "Web Walisuma"] },
      { id: 13, name: "Billeteras", parent_id: [12, "Carteras y billeteras"] },
      { id: 20, name: "Interno", parent_id: [1, "Todos"] },
    ],
    "product.template": [
      {
        id: 100, name: "Chal de Alpaca", description_sale: "Chal tejido a mano.\n\nAlpaca <100%>", list_price: 696,
        currency_id: [1, "BOB"], categ_id: [11, "Mujer"], product_variant_ids: [1001, 1002], default_code: "CHAL",
        write_date: "2026-12-01 10:20:30", sale_ok: true, is_published: true,
      },
      {
        id: 101, name: "Billetera Onix", description_sale: false, list_price: 222.72, currency_id: [1, "BOB"],
        categ_id: [13, "Billeteras"], product_variant_ids: [1010], default_code: false, write_date: "2026-12-02 08:00:00",
        sale_ok: true, is_published: true,
      },
      {
        id: 102, name: "Insumo interno", description_sale: false, list_price: 1, currency_id: [1, "BOB"],
        categ_id: [20, "Interno"], product_variant_ids: [1020], write_date: "2026-12-02 08:00:00", sale_ok: true, is_published: true,
      },
    ],
    "product.product": [
      { id: 1001, product_tmpl_id: [100, "Chal de Alpaca"], default_code: "CHAL-BEI", lst_price: 696, product_template_attribute_value_ids: [501], sale_ok: true, display_name: "Chal de Alpaca (Beige)" },
      { id: 1002, product_tmpl_id: [100, "Chal de Alpaca"], default_code: "CHAL-NGR", lst_price: 731, product_template_attribute_value_ids: [502], sale_ok: true, display_name: "Chal de Alpaca (Negro)" },
      { id: 1010, product_tmpl_id: [101, "Billetera Onix"], default_code: false, lst_price: 222.72, product_template_attribute_value_ids: [], sale_ok: true, display_name: "Billetera Onix" },
      { id: 1020, product_tmpl_id: [102, "Insumo interno"], default_code: false, lst_price: 1, product_template_attribute_value_ids: [], sale_ok: true },
    ],
    "product.template.attribute.value": [
      { id: 501, name: "Beige", attribute_id: [5, "Color"], product_tmpl_id: [100, "Chal de Alpaca"] },
      { id: 502, name: "Negro", attribute_id: [5, "Color"], product_tmpl_id: [100, "Chal de Alpaca"] },
    ],
    "product.pricelist": [{ id: 7, name: "Web USD", currency_id: [2, "USD"] }],
    "product.pricelist.item": [
      { id: 1, pricelist_id: [7, "Web USD"], compute_price: "fixed", applied_on: "1_product", product_tmpl_id: [100, "Chal"], product_id: false, fixed_price: 100, min_quantity: 0, date_start: false, date_end: false },
      { id: 2, pricelist_id: [7, "Web USD"], compute_price: "fixed", applied_on: "0_product_variant", product_tmpl_id: false, product_id: [1002, "Chal Negro"], fixed_price: 105, min_quantity: 0, date_start: false, date_end: false },
      { id: 3, pricelist_id: [7, "Web USD"], compute_price: "fixed", applied_on: "1_product", product_tmpl_id: [101, "Billetera"], product_id: false, fixed_price: 1, min_quantity: 5, date_start: false, date_end: false },
    ],
    "res.partner": [{ id: 50, name: "Cliente Existente", email: "cliente@ejemplo.bo" }],
    "sale.order": [],
    "sale.order.line": [],
    "crm.lead": [],
  };
}
