import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ErrorNegocio } from "../checkout/servicio";
import type { EventoPago } from "./types";

/**
 * Cliente de la pasarela Libélula (cobro con tarjeta en su página alojada), según la «Guía de
 * integración para empresas» v2.145 (abril de 2023). Diseño y páginas citadas: docs/PAGOS-TARJETA.md.
 *
 * Reglas que este cliente hace cumplir:
 * - Ningún dato de tarjeta pasa por aquí: el sitio solo recibe la URL de la pasarela.
 * - La única fuente de verdad del pago es la consulta servidor a servidor (`getStatus`). El aviso
 *   de Libélula no trae firma propia: solo dispara esa consulta.
 * - Libélula consulta por el identificador del comercio, no por su `id_transaccion`: por eso la
 *   transacción que se guarda en la orden es el identificador del intento (`idIntento`).
 * - El `appkey` viaja en el cuerpo de un POST, nunca en la URL, y nunca llega al registro.
 *
 * Todavía no está registrado en lib/payments/index.ts ni conectado al flujo de compra.
 */

export interface OpcionesLibelula {
  /** Llave del comercio. La de pruebas usa la misma URL que la de producción (guía, p. 4). */
  appkey: string;
  /** Secreto propio del sitio para firmar la URL de aviso (`callback_url`). */
  secretoAviso: string;
  baseUrl?: string;
  /** Dominios (y sus subdominios) a los que se acepta redirigir al cliente. */
  dominiosPasarela?: readonly string[];
  timeoutMs?: number;
  fetch?: typeof fetch;
  reloj?: () => number;
}

export interface SolicitudTarjeta {
  orderRef: string;
  /** Monto en bolivianos calculado por el servidor, con 2 decimales. */
  amountBob: number;
  /** Único dato personal que la guía exige (`email_cliente`, p. 5). */
  email: string;
  expiresInMinutes: number;
  /** Origen público del sitio, p. ej. `https://walisuma.bo`. */
  siteUrl: string;
  /** Página a la que vuelve el navegador. No confirma nada y no debe llevar el token del pedido. */
  returnUrl: string;
}

export interface CobroTarjeta {
  /** Identificador del intento: es lo que se guarda en la orden y se consulta. */
  transactionId: string;
  redirectUrl: string;
  /** Fin del día de vencimiento en Bolivia: Libélula vence por fecha, no por minutos. */
  expiresAt: string;
}

/** Error de integración: el mensaje es apto para el cliente; `codigo` va al registro. */
export class ErrorLibelula extends ErrorNegocio {
  constructor(
    message: string,
    status: number,
    readonly codigo: string,
  ) {
    super(message, status);
    this.name = "ErrorLibelula";
  }
}

const NO_DISPONIBLE = "El pago con tarjeta no está disponible en este momento. Intente nuevamente en unos minutos.";
const URL_API = "https://api.libelula.bo";
const DOMINIOS_PASARELA = ["libelula.bo", "todotix.com"] as const;

// --- Esquemas de lo que responde Libélula (validar en el borde) --------------------------

/** La guía declara booleanos, pero sus ejemplos traen 0 y 1 (p. 11 y 32). */
const logico = z
  .union([z.boolean(), z.literal(0), z.literal(1), z.enum(["0", "1", "true", "false"])])
  .transform((v) => v === true || v === 1 || v === "1" || v === "true");

const centavos = z
  .union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d{1,4})?$/)])
  .transform((v) => Math.round(Number(v) * 100));

const cabecera = z.object({ error: logico, existente: logico.optional(), mensaje: z.string().nullish() });
const registro = z.object({ url_pasarela_pagos: z.string() });
const consulta = z.object({
  datos: z.object({
    identificador: z.string(),
    valor_total: centavos,
    moneda: z.string(),
    pagado: logico,
    deuda_expirada: logico,
    fecha_pago: z.string().nullish(),
    url_pasarela_pagos: z.string().nullish(),
  }),
});

type Deuda = z.infer<typeof consulta>["datos"];

// --- Identificador del intento -----------------------------------------------------------

const REF_VALIDA = /^[A-Za-z0-9/_-]{3,40}$/;
const INTENTO_VALIDO = /^([A-Za-z0-9:_-]{3,40})\.(\d{1,12})\.(\d{8})$/;

function centavosDeBob(amountBob: number): number {
  const c = Math.round(amountBob * 100);
  if (!Number.isSafeInteger(c) || c <= 0) throw new RangeError("Monto a cobrar inválido");
  return c;
}

/** Fecha (AAAA-MM-DD) en Bolivia, UTC−4 todo el año. */
export function fechaBolivia(ms: number): string {
  return new Date(ms - 4 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Determinista: la misma orden, por el mismo monto y con el mismo vencimiento es la misma deuda.
 * Un reintento tras un corte de red, o volver a elegir tarjeta, no crea una segunda deuda pagable.
 */
export function idIntento(orderRef: string, amountBob: number, fechaVencimiento: string): string {
  if (!REF_VALIDA.test(orderRef)) throw new RangeError("Referencia de pedido inválida");
  return `${orderRef.replaceAll("/", ":")}.${centavosDeBob(amountBob)}.${fechaVencimiento.replaceAll("-", "")}`;
}

/** Referencia de la orden a la que pertenece un intento, o `null` si no tiene la forma esperada. */
export function ordenDeIntento(intento: string): string | null {
  const m = INTENTO_VALIDO.exec(intento);
  return m ? m[1]!.replaceAll(":", "/") : null;
}

// --- Aviso de pago -----------------------------------------------------------------------

function firmarIntento(intento: string, secreto: string): string {
  return createHmac("sha256", secreto).update(`libelula:aviso:${intento}`).digest("hex");
}

/**
 * Ruta del aviso con firma propia. Va en la ruta y no en la consulta porque Libélula anexa
 * `transaction_id` al «QueryString» (p. 16) y no documenta cómo lo une a una consulta existente.
 */
export function rutaAviso(intento: string, secreto: string): string {
  return `/api/pagos/webhook/libelula/${encodeURIComponent(intento)}/${firmarIntento(intento, secreto)}/`;
}

/** Comparación en tiempo constante. Un aviso válido NO prueba el pago: solo autoriza a consultarlo. */
export function avisoValido(intento: string, firma: string, secreto: string): boolean {
  const esperada = Buffer.from(firmarIntento(intento, secreto));
  const recibida = Buffer.from(firma);
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}

/** Fecha de pago de Libélula → ISO. La guía no indica la zona: se asume la hora de Bolivia. */
function fechaPagoIso(texto: string | null | undefined): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?/.exec(texto ?? "");
  if (!m) return undefined;
  const d = new Date(`${m[1]}T${m[2] ?? "00:00:00"}-04:00`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

// --- Cliente -----------------------------------------------------------------------------

export class LibelulaClient {
  readonly id = "libelula";
  private readonly base: string;
  private readonly dominios: readonly string[];
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;
  private readonly reloj: () => number;

  constructor(private readonly o: OpcionesLibelula) {
    if (!o.appkey) throw new Error("Falta el appkey de Libélula");
    if (o.secretoAviso.length < 32) throw new Error("El secreto del aviso de Libélula debe tener al menos 32 caracteres");
    this.base = (o.baseUrl ?? URL_API).replace(/\/+$/, "");
    if (!this.base.startsWith("https://")) throw new Error("La URL de Libélula debe usar https");
    this.dominios = o.dominiosPasarela ?? DOMINIOS_PASARELA;
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.fetcher = o.fetch ?? fetch;
    this.reloj = o.reloj ?? Date.now;
  }

  /** Registra la deuda y devuelve la URL de la pasarela (REGISTRAR DEUDA, p. 4 a 11). */
  async crearCobro(s: SolicitudTarjeta): Promise<CobroTarjeta> {
    const vence = fechaBolivia(this.reloj() + s.expiresInMinutes * 60_000);
    const intento = idIntento(s.orderRef, s.amountBob, vence);
    const esperado = centavosDeBob(s.amountBob);
    const { cab, datos } = await this.llamar("registrar", {
      email_cliente: s.email,
      // La tabla (p. 5) lo llama `identificador_deuda`; todos los ejemplos y las consultas, `identificador`.
      identificador: intento,
      fecha_vencimiento: vence,
      descripcion: `Pedido ${s.orderRef}`,
      callback_url: new URL(rutaAviso(intento, this.o.secretoAviso), s.siteUrl).href,
      url_retorno: s.returnUrl,
      moneda: "BOB",
      emite_factura: false,
      // Una sola línea con el total: el monto no depende de cómo redondee la pasarela cada ítem.
      lineas_detalle_deuda: [{ concepto: `Pedido ${s.orderRef}`, cantidad: 1, costo_unitario: esperado / 100 }],
    });

    let url: string | null | undefined;
    if (cab.error || cab.existente) {
      // Puede ser un reintento de la misma deuda: se recupera por consulta y se comprueba el monto.
      if (cab.error) this.registrar("WARNING", "Libélula rechazó el registro de la deuda", { intento, mensaje: this.limpiar(cab.mensaje) });
      const deuda = await this.consultar(intento);
      if (deuda.pagado) throw new ErrorLibelula("La orden ya fue pagada", 409, "YA_PAGADA");
      if (deuda.deuda_expirada || deuda.moneda !== "BOB" || deuda.valor_total !== esperado) {
        throw this.falla("La deuda existente no coincide con el cobro", "DEUDA_DISTINTA", { intento });
      }
      url = deuda.url_pasarela_pagos;
    } else {
      url = registro.safeParse(datos).data?.url_pasarela_pagos;
    }
    return {
      transactionId: intento,
      redirectUrl: this.urlPasarela(url, intento),
      expiresAt: new Date(`${vence}T23:59:59-04:00`).toISOString(),
    };
  }

  /** Estado real de un intento (CONSULTAR DEUDAS POR IDENTIFICADOR, p. 34 a 38). */
  async getStatus(transactionId: string): Promise<EventoPago> {
    const orderRef = ordenDeIntento(transactionId);
    if (!orderRef) throw new ErrorLibelula("Transacción no reconocida", 400, "INTENTO_INVALIDO");
    const d = await this.consultar(transactionId);
    if (!d.pagado) return { transactionId, orderRef, status: d.deuda_expirada ? "expired" : "pending" };
    if (d.moneda !== "BOB") throw this.falla("Libélula informa un pago en otra moneda", "MONEDA_DISTINTA", { intento: transactionId });
    // Quien confirma la orden debe comparar `amountBob` con el monto registrado en ella.
    return { transactionId, orderRef, status: "paid", paidAt: fechaPagoIso(d.fecha_pago), amountBob: d.valor_total / 100 };
  }

  private async consultar(intento: string): Promise<Deuda> {
    const { cab, datos } = await this.llamar("consultar_deudas/por_identificador", { identificador: intento });
    // Un error de consulta nunca se interpreta como «no pagado»: se informa y se reintenta después.
    if (cab.error) throw this.falla("Libélula no devolvió la deuda", "CONSULTA_RECHAZADA", { intento, mensaje: this.limpiar(cab.mensaje) });
    const r = consulta.safeParse(datos);
    if (!r.success) throw this.falla("Respuesta de Libélula con forma inesperada", "RESPUESTA_INVALIDA", { intento });
    if (r.data.datos.identificador !== intento) throw this.falla("Libélula devolvió otra deuda", "DEUDA_AJENA", { intento });
    return r.data.datos;
  }

  private async llamar(ruta: string, cuerpo: Record<string, unknown>) {
    let r: Response;
    let datos: unknown;
    try {
      r = await this.fetcher(`${this.base}/rest/deuda/${ruta}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ appkey: this.o.appkey, ...cuerpo }),
        // El cuerpo lleva el appkey: no se reenvía a otra dirección.
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      datos = await r.json();
    } catch {
      throw this.falla("Libélula no respondió o respondió sin JSON", "SIN_RESPUESTA", { ruta });
    }
    if (!r.ok) throw this.falla("Libélula respondió con error HTTP", "HTTP", { ruta, status: r.status });
    const cab = cabecera.safeParse(datos);
    if (!cab.success) throw this.falla("Respuesta de Libélula con forma inesperada", "RESPUESTA_INVALIDA", { ruta });
    return { cab: cab.data, datos };
  }

  /** Solo se redirige al cliente por https y a un dominio conocido de la pasarela. */
  private urlPasarela(texto: string | null | undefined, intento: string): string {
    const u = texto && URL.canParse(texto) ? new URL(texto) : null;
    const conocido = u && this.dominios.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
    if (!u || u.protocol !== "https:" || u.username || u.password || !conocido) {
      throw this.falla("URL de pasarela no admitida", "URL_NO_ADMITIDA", { intento, origen: u?.origin });
    }
    return u.href;
  }

  private falla(motivo: string, codigo: string, datos: Record<string, unknown>): ErrorLibelula {
    this.registrar("ERROR", motivo, { codigo, ...datos });
    return new ErrorLibelula(NO_DISPONIBLE, 503, codigo);
  }

  private registrar(severity: "WARNING" | "ERROR", message: string, datos: Record<string, unknown>) {
    console.warn(JSON.stringify({ severity, message, proveedor: this.id, ...datos }));
  }

  /** El mensaje de la pasarela es texto ajeno: se recorta y se le quitan la llave y los correos. */
  private limpiar(mensaje: string | null | undefined): string | undefined {
    return mensaje
      ?.replaceAll(this.o.appkey, "[llave]")
      .replace(/[^\s@]+@[^\s@]+/g, "[correo]")
      .slice(0, 200);
  }
}
