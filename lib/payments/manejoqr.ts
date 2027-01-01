import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ErrorNegocio } from "../checkout/servicio";
import { permitir } from "../security/rate-limit";
import { AvisoNoReconocido } from "./types";
import type { EstadoPago, EventoPago, QrEmitido, QrPaymentProvider, SolicitudQr } from "./types";

/**
 * Proveedor de cobro QR a través de ManejoQRSimple (contrato para consumidores `/api/v1`,
 * `docs/10-contrato-consumidores.md` de ese proyecto). El sitio no conoce al banco: las
 * credenciales de BISA (o del banco que sea) viven solo en ManejoQRSimple, que emite el QR,
 * lo concilia contra el banco y lo anula con constancia.
 *
 * Reglas que este adaptador hace cumplir:
 * - La fuente de verdad del pago es `estadoCobro` (GET). El aviso firmado solo acelera:
 *   `parseWebhook` lo verifica y el caso de uso vuelve a consultar el estado antes de confirmar.
 * - Solo `CONFIRMADO` con el monto cobrado igual al pedido cuenta como pagado; en producción,
 *   además, nunca un pago del riel `simulado` (el demo de ManejoQRSimple).
 * - Los montos viajan como texto decimal con punto, construido desde centavos enteros.
 * - Emitir es idempotente por intento: dos emisiones simultáneas de la misma orden comparten
 *   referencia externa y ManejoQRSimple devuelve un solo QR.
 */

export const CABECERA_FIRMA_MQS = "x-mqs-firma";
/** Antigüedad máxima aceptada del aviso, en segundos (igual que `verificarFirma` de ManejoQRSimple). */
export const TOLERANCIA_FIRMA_S = 300;
/** Espera máxima de una consulta adicional: no debe agotar los 10 segundos de quien avisa un pago ni la paciencia del comprador. */
const CONSULTA_BREVE_MS = 3_000;
/** Un QR al que le queda menos que esto no se vuelve a entregar: vencería mientras lo pagan. */
const VIGENCIA_MINIMA_MS = 5 * 60_000;

export interface OpcionesManejoQr {
  /** URL base del servicio, p. ej. `https://cobros.ejemplo.bo` (sin `/api/v1`). */
  baseUrl: string;
  /** Token de consumidor (`CONSUMIDOR_TOKEN_<ID>` en ManejoQRSimple). */
  token: string;
  /** Secreto del aviso (`CONSUMIDOR_AVISO_SECRETO_<ID>` en ManejoQRSimple). */
  secretoAviso: string | undefined;
  /** Con `true` (producción), un pago del riel `simulado` nunca cuenta como pagado. */
  produccion?: boolean;
  /** Tope de emisiones por hora de esta instancia, por debajo del cupo de ManejoQRSimple. */
  maxEmisionesPorHora?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
  reloj?: () => number;
}

/** Error de integración: el mensaje es apto para el cliente; `codigo` y `detalle` van al registro. */
export class ErrorManejoQr extends ErrorNegocio {
  constructor(
    message: string,
    status: number,
    readonly codigo?: string,
    readonly detalle?: string,
    override readonly sinRespuesta = false,
  ) {
    super(message, status);
    this.name = "ErrorManejoQr";
  }
}

const NO_DISPONIBLE = "El cobro con QR no está disponible en este momento. Intente nuevamente en unos minutos.";
const EN_REVISION = "El pago anterior de esta orden está en revisión. Contáctenos para completarla.";

function registrar(severity: "WARNING" | "ERROR", message: string, datos: Record<string, unknown>) {
  console.warn(JSON.stringify({ severity, message, proveedor: "manejoqr", ...datos }));
}

// --- Esquemas de lo que responde ManejoQRSimple (regla: validar en el borde) -----------

const decimal = z.string().regex(/^\d+(\.\d{1,2})?$/);
const idCobro = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);

const pago = z
  .object({
    confirmadoEn: z.string(),
    ocurridoEn: z.string().nullable().optional(),
    /** `null` si su evidencia no trae el monto que entró. */
    monto: decimal.nullable(),
    riel: z.string().nullable().optional(),
    confirmadoPor: z.string().optional(),
  })
  .nullable();

const cobro = z.object({
  id: idCobro,
  referenciaExterna: z.string(),
  estado: z.string(),
  monto: decimal,
  moneda: z.literal("BOB"),
  qr: z.object({ version: z.number().int(), venceEn: z.string(), imagenDisponible: z.boolean() }).nullable().optional(),
  pago: pago.optional(),
});

const respuestaCrear = z.object({ cobro, imagenQrBase64: z.string().min(1).nullable().optional() });
const respuestaEstado = z.object({ cobro });
const respuestaImagen = z.object({ imagenQrBase64: z.string().min(1) });
const respuestaError = z.object({ error: z.object({ codigo: z.string() }) });

const aviso = z.object({
  evento: z.literal("cobro.confirmado"),
  idEvento: z.string(),
  cobro: cobro.extend({ estado: z.literal("CONFIRMADO"), pago: pago.unwrap() }),
});

type Cobro = z.infer<typeof cobro>;

const TERMINALES_SIN_PAGO = new Set(["ANULADO", "VENCIDO", "RECHAZADO"]);

// --- Conversión de montos y referencias ------------------------------------------------

/** Centavos enteros desde un decimal con punto ("150.50" → 15050), sin pasar por float. */
export function centavosDesdeDecimal(texto: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(texto);
  if (!m) throw new RangeError("Monto decimal inválido");
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Decimal con punto desde un monto en BOB que ya trae 2 decimales (1183.2 → "1183.20"). */
export function decimalDesdeBob(amountBob: number): string {
  const centavos = Math.round(amountBob * 100);
  if (!Number.isSafeInteger(centavos) || centavos <= 0) throw new RangeError("Monto a cobrar inválido");
  return `${Math.floor(centavos / 100)}.${String(centavos % 100).padStart(2, "0")}`;
}

/** Sufijo de la referencia externa: estable para una misma clave de emisión, aleatorio sin ella. */
export function sufijoEmision(clave?: string): string {
  return clave ? createHash("sha256").update(clave).digest("hex").slice(0, 12) : randomBytes(6).toString("hex");
}

/**
 * ManejoQRSimple no recicla una referencia externa y el sitio emite un QR nuevo al
 * regenerar: cada emisión lleva un sufijo. La referencia del pedido no admite «:» ni «.»
 * (`lib/pedidos-api.ts`), así que «/»→«:» y el «.» final son reversibles.
 */
export function referenciaExterna(orderRef: string, sufijo = sufijoEmision()): string {
  if (!/^[A-Za-z0-9/_-]{3,40}$/.test(orderRef)) throw new RangeError("Referencia de pedido inválida");
  return `${orderRef.replaceAll("/", ":")}.${sufijo}`;
}

export function referenciaPedido(externa: string): string | undefined {
  const i = externa.lastIndexOf(".");
  if (i <= 0) return undefined;
  return externa.slice(0, i).replaceAll(":", "/");
}

/**
 * Estado del contrato → estado del sitio. Solo `CONFIRMADO` con monto exacto (y, en
 * producción, de un riel que no sea `simulado`) es pagado.
 */
export function estadoDelSitio(c: Pick<Cobro, "estado" | "monto" | "pago">, produccion = false): EstadoPago {
  switch (c.estado) {
    case "CONFIRMADO":
      if (!c.pago?.monto || (produccion && c.pago.riel === "simulado")) return "pending";
      return centavosDesdeDecimal(c.pago.monto) === centavosDesdeDecimal(c.monto) ? "paid" : "pending";
    case "VENCIDO":
      return "expired";
    case "ANULADO":
    case "RECHAZADO":
      return "failed";
    default:
      // BORRADOR, QR_ACTIVO, PAGO_DETECTADO (sin conciliar), EN_REVISION y estados futuros.
      return "pending";
  }
}

// --- Firma del aviso ---------------------------------------------------------------------

/** Firma un aviso como ManejoQRSimple (`t=<s>,v1=<hmac>` sobre `<t>.<cuerpo>`). Para pruebas. */
export function firmarAviso(cuerpo: string, secreto: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secreto).update(`${t}.${cuerpo}`, "utf8").digest("hex")}`;
}

/** Verificación en tiempo constante; nunca lanza ante una cabecera mal formada. */
export function avisoValido(cuerpo: string, cabecera: string | null, secreto: string, ahoraMs: number): boolean {
  if (!cabecera || cabecera.length > 512) return false;
  const partes = new Map(
    cabecera.split(",").map((p) => {
      const i = p.indexOf("=");
      return i === -1 ? ["", ""] : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = partes.get("t");
  const recibida = partes.get("v1");
  if (!t || !/^\d{1,12}$/.test(t) || recibida === undefined) return false;
  if (Math.abs(Math.floor(ahoraMs / 1000) - Number(t)) > TOLERANCIA_FIRMA_S) return false;
  const esperada = Buffer.from(createHmac("sha256", secreto).update(`${t}.${cuerpo}`, "utf8").digest("hex"));
  const dada = Buffer.from(recibida);
  return dada.length === esperada.length && timingSafeEqual(dada, esperada);
}

// --- Proveedor ---------------------------------------------------------------------------

export class ManejoQrProvider implements QrPaymentProvider {
  readonly id = "manejoqr";
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly plazoBreve: number;
  private readonly fetcher: typeof fetch;
  private readonly reloj: () => number;

  constructor(private readonly o: OpcionesManejoQr) {
    this.base = `${o.baseUrl.replace(/\/+$/, "")}/api/v1`;
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.plazoBreve = Math.min(this.timeoutMs, CONSULTA_BREVE_MS);
    this.fetcher = o.fetch ?? fetch;
    this.reloj = o.reloj ?? Date.now;
  }

  private async llamar(metodo: "GET" | "POST", ruta: string, cuerpo?: unknown, timeoutMs = this.timeoutMs): Promise<{ status: number; datos: unknown }> {
    let r: Response;
    try {
      r = await this.fetcher(`${this.base}${ruta}`, {
        method: metodo,
        headers: {
          authorization: `Bearer ${this.o.token}`,
          accept: "application/json",
          ...(cuerpo === undefined ? {} : { "content-type": "application/json" }),
        },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      registrar("ERROR", "ManejoQRSimple no respondió", { ruta: metodo === "GET" ? "consulta" : ruta.split("/").pop() });
      throw new ErrorManejoQr(NO_DISPONIBLE, 503, "SIN_RESPUESTA", undefined, true);
    }
    const datos: unknown = await r.json().catch(() => null);
    if (!r.ok) {
      const codigo = respuestaError.safeParse(datos).data?.error.codigo;
      throw this.traducir(r.status, codigo);
    }
    return { status: r.status, datos };
  }

  /** Código del contrato → error con mensaje útil para el cliente; el código queda en el registro. */
  private traducir(status: number, codigo: string | undefined): ErrorManejoQr {
    registrar(status >= 500 || status === 401 ? "ERROR" : "WARNING", "ManejoQRSimple rechazó la operación", { status, codigo });
    if (codigo === "PAGADO_NO_SE_ANULA") return new ErrorManejoQr("La orden ya fue pagada", 409, codigo);
    if (status === 409) return new ErrorManejoQr(EN_REVISION, 409, codigo);
    if (status === 404) return new ErrorManejoQr("Cobro no encontrado", 404, codigo);
    return new ErrorManejoQr(NO_DISPONIBLE, 503, codigo, String(status), status >= 500);
  }

  private respuestaInvalida(detalle: string): ErrorManejoQr {
    registrar("ERROR", "Respuesta de ManejoQRSimple no reconocida", { detalle });
    return new ErrorManejoQr(NO_DISPONIBLE, 502, "RESPUESTA_NO_RECONOCIDA", detalle);
  }

  async createQr(s: SolicitudQr): Promise<QrEmitido> {
    // Contra el agotamiento del cupo por hora de ManejoQRSimple (60 por consumidor).
    if (!permitir("manejoqr:emisiones", this.o.maxEmisionesPorHora ?? 40, 3_600_000, this.reloj(), "emisiones")) {
      registrar("WARNING", "Tope local de emisiones por hora alcanzado", {});
      throw new ErrorManejoQr(NO_DISPONIBLE, 503, "TOPE_LOCAL");
    }
    const solicitud = {
      concepto: s.description.slice(0, 100),
      monto: decimalDesdeBob(s.amountBob),
      // El contrato vige por horas; el banco vence por día y ManejoQRSimple anula al vencer.
      horasDeVigencia: Math.max(1, Math.ceil(s.expiresInMinutes / 60)),
    };
    // Sin clave, sufijo aleatorio; con clave, todas las referencias de este intento son deterministas,
    // para que dos emisiones simultáneas terminen siempre en el mismo QR.
    const clave = s.idempotencyKey;
    const ref = (extra?: string) => referenciaExterna(s.orderRef, sufijoEmision(clave && (extra ? `${clave}:${extra}` : clave)));
    let c: Cobro;
    let imagen: string | null | undefined;
    try {
      ({ c, imagen } = await this.crear({ ...solicitud, referenciaExterna: ref() }));
    } catch (e) {
      if (!clave || !(e instanceof ErrorManejoQr) || e.codigo !== "IMPORTE_DISTINTO_CON_MISMA_REFERENCIA") throw e;
      // Un intento anterior con otro monto (cambió la tasa): se emite con una referencia propia del monto.
      registrar("WARNING", "Referencia del intento usada con otro monto", {});
      ({ c, imagen } = await this.crear({ ...solicitud, referenciaExterna: ref(`monto:${solicitud.monto}`) }));
    }
    if (TERMINALES_SIN_PAGO.has(c.estado)) {
      // La referencia de este intento ya terminó sin pago: se emite con otra, derivada de ese cobro.
      ({ c, imagen } = await this.crear({ ...solicitud, referenciaExterna: ref(c.id) }));
      if (TERMINALES_SIN_PAGO.has(c.estado)) throw new ErrorManejoQr(NO_DISPONIBLE, 503, "REFERENCIA_TERMINADA");
    }
    if (c.estado === "BORRADOR") throw new ErrorManejoQr(NO_DISPONIBLE, 503, "BORRADOR");
    if (c.estado !== "QR_ACTIVO") {
      registrar("ERROR", "La referencia de la emisión ya tiene un pago", { cobro: c.id, estado: c.estado });
      throw new ErrorManejoQr(EN_REVISION, 409, c.estado);
    }
    try {
      if (centavosDesdeDecimal(c.monto) !== Math.round(s.amountBob * 100)) throw this.respuestaInvalida("monto distinto");
      if (!c.qr) throw this.respuestaInvalida("sin QR");
      imagen ??= await this.imagen(c.id);
      return { transactionId: c.id, qrPayload: "", qrImage: `data:image/png;base64,${imagen}`, expiresAt: c.qr.venceEn };
    } catch (e) {
      // El QR existe y es cobrable en el banco pero el sitio no lo va a seguir: se anula.
      await this.llamar("POST", `/cobros/${encodeURIComponent(c.id)}/anular`, { motivo: "Emisión descartada por el sitio" }).catch(() => {
        registrar("ERROR", "No se pudo anular un QR descartado", { cobro: c.id });
      });
      throw e;
    }
  }

  async recuperarQr(transactionId: string, amountBob: number): Promise<QrEmitido | null> {
    const c = await this.leerCobro(transactionId, this.plazoBreve);
    if (c.estado !== "QR_ACTIVO" || !c.qr || centavosDesdeDecimal(c.monto) !== Math.round(amountBob * 100)) return null;
    // Una fecha ilegible da NaN y tampoco pasa.
    if (!(Date.parse(c.qr.venceEn) - this.reloj() >= VIGENCIA_MINIMA_MS)) return null;
    return { transactionId: c.id, qrPayload: "", qrImage: `data:image/png;base64,${await this.imagen(c.id, this.plazoBreve)}`, expiresAt: c.qr.venceEn };
  }

  private async crear(cuerpo: Record<string, unknown>): Promise<{ c: Cobro; imagen: string | null | undefined }> {
    const { datos } = await this.llamar("POST", "/cobros", cuerpo);
    const r = respuestaCrear.safeParse(datos);
    if (!r.success) throw this.respuestaInvalida("crearCobro");
    return { c: r.data.cobro, imagen: r.data.imagenQrBase64 };
  }

  private async imagen(id: string, timeoutMs?: number): Promise<string> {
    const { datos } = await this.llamar("GET", `/cobros/${encodeURIComponent(id)}/qr`, undefined, timeoutMs);
    const r = respuestaImagen.safeParse(datos);
    if (!r.success) throw this.respuestaInvalida("imagen del QR");
    return r.data.imagenQrBase64;
  }

  /**
   * ManejoQRSimple informa `CONFIRMADO` sin `pago` si le falla la lectura de su evidencia. Suele ser
   * pasajero: se consulta una vez más antes de tratar un pago bueno como uno por revisar.
   */
  private async cobro(transactionId: string): Promise<Cobro> {
    const c = await this.leerCobro(transactionId);
    return c.estado === "CONFIRMADO" && !c.pago ? this.leerCobro(transactionId, this.plazoBreve) : c;
  }

  private async leerCobro(transactionId: string, timeoutMs?: number): Promise<Cobro> {
    const id = idCobro.parse(transactionId);
    const { datos } = await this.llamar("GET", `/cobros/${encodeURIComponent(id)}`, undefined, timeoutMs);
    const r = respuestaEstado.safeParse(datos);
    if (!r.success || r.data.cobro.id !== id) throw this.respuestaInvalida("estadoCobro");
    return r.data.cobro;
  }

  async getStatus(transactionId: string): Promise<EventoPago> {
    return this.evento(await this.cobro(transactionId));
  }

  /**
   * Anula el QR al reemplazarlo o al limpiar el pedido. Lanza si está pagado o en revisión, o si no se
   * pudo saber. Un `VENCIDO` también se anula: es lo que hace que ManejoQRSimple vuelva a consultar al
   * banco y descubra un pago tardío. `ANULADO` y `RECHAZADO` son definitivos y no se tocan.
   */
  async cancel(transactionId: string): Promise<void> {
    const c = await this.leerCobro(transactionId);
    if (c.estado === "ANULADO" || c.estado === "RECHAZADO") return;
    await this.llamar("POST", `/cobros/${encodeURIComponent(c.id)}/anular`, { motivo: "QR reemplazado o dado de baja desde el sitio" });
  }

  async parseWebhook(rawBody: string, headers: Headers): Promise<EventoPago> {
    if (!this.o.secretoAviso) throw new Error("Secreto del aviso no configurado");
    if (!avisoValido(rawBody, headers.get(CABECERA_FIRMA_MQS), this.o.secretoAviso, this.reloj())) {
      throw new Error("Firma inválida");
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new AvisoNoReconocido();
    }
    const r = aviso.safeParse(json);
    if (!r.success) throw new AvisoNoReconocido();
    // Acelerador, no verdad: el caso de uso vuelve a consultar `getStatus` antes de confirmar.
    return this.evento(r.data.cobro);
  }

  private evento(c: Cobro): EventoPago {
    const status = estadoDelSitio(c, this.o.produccion);
    // El riel simulado en producción no es dinero: no hay pago que revisar.
    // `EN_REVISION` es un pago que no concilió o que llegó tarde; ManejoQRSimple no informa su monto.
    const inReview =
      c.estado === "EN_REVISION" || (c.estado === "CONFIRMADO" && status !== "paid" && !(this.o.produccion && c.pago?.riel === "simulado"));
    if (c.estado === "CONFIRMADO" && status !== "paid") {
      const motivo = this.o.produccion && c.pago?.riel === "simulado"
        ? "Cobro confirmado por el riel simulado en producción"
        : !c.pago?.monto
          ? "Cobro confirmado sin datos del pago"
          : "Cobro confirmado con monto distinto al pedido";
      // Lo decide una persona, no el sitio.
      registrar(c.pago?.riel === "simulado" ? "ERROR" : "WARNING", motivo, { cobro: c.id });
    }
    return {
      transactionId: c.id,
      orderRef: referenciaPedido(c.referenciaExterna),
      status,
      ...(inReview ? { inReview, requestedBob: centavosDesdeDecimal(c.monto) / 100 } : {}),
      ...((status === "paid" || inReview) && c.pago ? { paidAt: c.pago.ocurridoEn ?? c.pago.confirmadoEn, ...(c.pago.monto ? { amountBob: centavosDesdeDecimal(c.pago.monto) / 100 } : {}), requestedBob: centavosDesdeDecimal(c.monto) / 100 } : {}),
    };
  }
}
