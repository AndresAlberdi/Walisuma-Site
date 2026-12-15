/**
 * Cliente mínimo de la API externa de Odoo con dos transportes:
 *
 *  - json2   (Odoo 19+):  POST {url}/json/2/{modelo}/{método}
 *            Cabeceras: Authorization: bearer <API key>, X-Odoo-Database: <bd>.
 *            Cuerpo: argumentos con nombre ({ ids, domain, fields, vals_list, ... }).
 *  - jsonrpc (Odoo 14–18, obsoleto desde 19): POST {url}/jsonrpc, servicio "object",
 *            método "execute_kw" con uid obtenido por common.authenticate.
 *
 * La interfaz pública es la misma para ambos, de modo que el proveedor de comercio no
 * conoce el transporte. Los mensajes de error que se propagan no incluyen credenciales.
 */

export type Dominio = unknown[];

export interface OdooClientOptions {
  url: string;
  db: string;
  apiKey: string;
  protocol: "json2" | "jsonrpc";
  login?: string;
  timeoutMs?: number;
  /** Contexto base (idioma, compañía) añadido a cada llamada. */
  context?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

// Sin propiedades de parámetro (`constructor(readonly x)`): este módulo se ejecuta
// también con el type stripping nativo de Node (scripts/cargar-catalogo-odoo.mts),
// que no las admite.
export class OdooError extends Error {
  readonly status?: number;
  readonly odooName?: string;

  constructor(message: string, status?: number, odooName?: string) {
    super(message);
    this.name = "OdooError";
    this.status = status;
    this.odooName = odooName;
  }
}

interface LecturaOpciones {
  fields: string[];
  limit?: number;
  offset?: number;
  order?: string;
  context?: Record<string, unknown>;
}

export class OdooClient {
  private uid: number | null = null;
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly o: OdooClientOptions;

  constructor(o: OdooClientOptions) {
    this.o = o;
    this.base = o.url.replace(/\/+$/, "");
    this.f = o.fetchImpl ?? fetch;
  }

  get protocol() {
    return this.o.protocol;
  }

  private ctx(extra?: Record<string, unknown>) {
    return { ...(this.o.context ?? {}), ...(extra ?? {}) };
  }

  private async post(url: string, body: unknown, headers: Record<string, string>): Promise<unknown> {
    let res: Response;
    try {
      res = await this.f(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 15000),
        cache: "no-store",
      });
    } catch (e) {
      const motivo = e instanceof Error && e.name === "TimeoutError" ? "tiempo de espera agotado" : "sin conexión";
      throw new OdooError(`Odoo no respondió (${motivo})`);
    }
    const texto = await res.text();
    let datos: unknown = null;
    try {
      datos = texto ? JSON.parse(texto) : null;
    } catch {
      throw new OdooError(`Respuesta no JSON de Odoo (HTTP ${res.status})`, res.status);
    }
    if (!res.ok) {
      const d = datos as { name?: string; message?: string } | null;
      throw new OdooError(`Odoo HTTP ${res.status}: ${d?.message ?? "error"}`, res.status, d?.name);
    }
    return datos;
  }

  private async rpc(service: string, method: string, args: unknown[]): Promise<unknown> {
    const d = (await this.post(
      `${this.base}/jsonrpc`,
      { jsonrpc: "2.0", method: "call", params: { service, method, args }, id: Date.now() },
      {},
    )) as { result?: unknown; error?: { message?: string; data?: { name?: string; message?: string } } };
    if (d?.error) {
      throw new OdooError(`Odoo: ${d.error.data?.message ?? d.error.message ?? "error"}`, 200, d.error.data?.name);
    }
    return d?.result;
  }

  private async autenticar(): Promise<number> {
    if (this.uid) return this.uid;
    const uid = await this.rpc("common", "authenticate", [this.o.db, this.o.login, this.o.apiKey, {}]);
    if (typeof uid !== "number" || uid <= 0) throw new OdooError("Credenciales de Odoo rechazadas", 401);
    this.uid = uid;
    return uid;
  }

  /**
   * Llamada genérica. `ids` se envía como primer argumento posicional en JSON-RPC y como
   * `ids` en JSON-2; `posicionales` solo aplica a JSON-RPC (p. ej. el dominio de search_read).
   */
  async call<T = unknown>(
    model: string,
    method: string,
    p: { ids?: number[]; posicionales?: unknown[]; kwargs?: Record<string, unknown> } = {},
  ): Promise<T> {
    const kwargs = { ...(p.kwargs ?? {}) };
    const context = this.ctx(kwargs.context as Record<string, unknown> | undefined);
    delete kwargs.context;
    if (this.o.protocol === "json2") {
      const body: Record<string, unknown> = { ...kwargs, context };
      if (p.ids) body.ids = p.ids;
      return (await this.post(`${this.base}/json/2/${model}/${method}`, body, {
        authorization: `bearer ${this.o.apiKey}`,
        "x-odoo-database": this.o.db,
      })) as T;
    }
    const uid = await this.autenticar();
    const args = [...(p.ids ? [p.ids] : []), ...(p.posicionales ?? [])];
    return (await this.rpc("object", "execute_kw", [this.o.db, uid, this.o.apiKey, model, method, args, { ...kwargs, context }])) as T;
  }

  searchRead<T = Record<string, unknown>>(model: string, domain: Dominio, o: LecturaOpciones): Promise<T[]> {
    const kw: Record<string, unknown> = { fields: o.fields, context: o.context };
    if (o.limit) kw.limit = o.limit;
    if (o.offset) kw.offset = o.offset;
    if (o.order) kw.order = o.order;
    if (this.o.protocol === "json2") return this.call<T[]>(model, "search_read", { kwargs: { domain, ...kw } });
    return this.call<T[]>(model, "search_read", { posicionales: [domain], kwargs: kw });
  }

  read<T = Record<string, unknown>>(model: string, ids: number[], fields: string[]): Promise<T[]> {
    return this.call<T[]>(model, "read", { ids, kwargs: { fields } });
  }

  async create(model: string, vals: Record<string, unknown>): Promise<number> {
    const r =
      this.o.protocol === "json2"
        ? await this.call<number[] | number>(model, "create", { kwargs: { vals_list: [vals] } })
        : await this.call<number[] | number>(model, "create", { posicionales: [vals] });
    const id = Array.isArray(r) ? r[0] : r;
    if (typeof id !== "number") throw new OdooError(`create en ${model} no devolvió un id`);
    return id;
  }

  async write(model: string, ids: number[], vals: Record<string, unknown>): Promise<void> {
    if (this.o.protocol === "json2") await this.call(model, "write", { ids, kwargs: { vals } });
    else await this.call(model, "write", { ids, posicionales: [vals] });
  }
}
