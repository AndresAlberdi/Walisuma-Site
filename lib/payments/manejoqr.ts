import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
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
 * - Solo `CONFIRMADO` con el monto cobrado igual al pedido cuenta como pagado. Un cobro
 *   confirmado por menos (resolución manual en ManejoQRSimple) queda pendiente para revisión.
 * - Los montos viajan como texto decimal con punto, construido desde centavos enteros.
 */

export const CABECERA_FIRMA_MQS = "x-mqs-firma";
/** Antigüedad máxima aceptada del aviso, en segundos (igual que `verificarFirma` de ManejoQRSimple). */
export const TOLERANCIA_FIRMA_S = 300;

export interface OpcionesManejoQr {
  /** URL base del servicio, p. ej. `https://cobros.ejemplo.bo` (sin `/api/v1`). */
  baseUrl: string;
  /** Token de consumidor (`CONSUMIDOR_TOKEN_<ID>` en ManejoQRSimple). */
  token: string;
  /** Secreto del aviso (`CONSUMIDOR_AVISO_SECRETO_<ID>` en ManejoQRSimple). */
  secretoAviso: string | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
  reloj?: () => number;
}

export class ErrorManejoQr extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly codigo?: string,
  ) {
    super(message);
    this.name = "ErrorManejoQr";
  }
}

// --- Esquemas de lo que responde ManejoQRSimple (regla: validar en el borde) -----------

const decimal = z.string().regex(/^\d+(\.\d{1,2})?$/);
const idCobro = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);

const pago = z
  .object({
    confirmadoEn: z.string(),
    ocurridoEn: z.string().nullable().optional(),
    monto: decimal,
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

const respuestaCrear = z.object({ cobro, imagenQrBase64: z.string().min(1).optional() });
const respuestaEstado = z.object({ cobro });
const respuestaError = z.object({ error: z.object({ codigo: z.string() }) });

const aviso = z.object({
  evento: z.literal("cobro.confirmado"),
  idEvento: z.string(),
  cobro: cobro.extend({ estado: z.literal("CONFIRMADO"), pago: pago.unwrap() }),
});

type Cobro = z.infer<typeof cobro>;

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

/**
 * ManejoQRSimple no recicla una referencia externa y el sitio emite un QR nuevo al
 * regenerar: cada emisión lleva un sufijo aleatorio. La referencia del pedido no admite
 * «:» ni «.» (`lib/pedidos-api.ts`), así que «/»→«:» y el «.» final son reversibles.
 */
export function referenciaExterna(orderRef: string, sufijo = randomBytes(4).toString("hex")): string {
  if (!/^[A-Za-z0-9/_-]{3,40}$/.test(orderRef)) throw new RangeError("Referencia de pedido inválida");
  return `${orderRef.replaceAll("/", ":")}.${sufijo}`;
}

export function referenciaPedido(externa: string): string | undefined {
  const i = externa.lastIndexOf(".");
  if (i <= 0) return undefined;
  return externa.slice(0, i).replaceAll(":", "/");
}

/** Estado del contrato → estado del sitio. Solo `CONFIRMADO` con monto exacto es pagado. */
export function estadoDelSitio(c: Pick<Cobro, "estado" | "monto" | "pago">): EstadoPago {
  switch (c.estado) {
    case "CONFIRMADO":
      return c.pago && centavosDesdeDecimal(c.pago.monto) === centavosDesdeDecimal(c.monto) ? "paid" : "pending";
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
  private readonly fetcher: typeof fetch;
  private readonly reloj: () => number;

  constructor(private readonly o: OpcionesManejoQr) {
    this.base = `${o.baseUrl.replace(/\/+$/, "")}/api/v1`;
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.fetcher = o.fetch ?? fetch;
    this.reloj = o.reloj ?? Date.now;
  }

  private async llamar(metodo: "GET" | "POST", ruta: string, cuerpo?: unknown): Promise<{ status: number; datos: unknown }> {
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
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ErrorManejoQr("ManejoQRSimple no respondió", 503);
    }
    const datos: unknown = await r.json().catch(() => null);
    if (!r.ok) {
      const codigo = respuestaError.safeParse(datos).data?.error.codigo;
      throw new ErrorManejoQr(`ManejoQRSimple respondió ${r.status}${codigo ? ` ${codigo}` : ""}`, r.status, codigo);
    }
    return { status: r.status, datos };
  }

  async createQr(s: SolicitudQr): Promise<QrEmitido> {
    const { datos } = await this.llamar("POST", "/cobros", {
      referenciaExterna: referenciaExterna(s.orderRef),
      concepto: s.description.slice(0, 100),
      monto: decimalDesdeBob(s.amountBob),
      // El contrato vige por horas; el banco vence por día y ManejoQRSimple anula al vencer.
      horasDeVigencia: Math.max(1, Math.ceil(s.expiresInMinutes / 60)),
    });
    const r = respuestaCrear.safeParse(datos);
    if (!r.success) throw new ErrorManejoQr("Respuesta de ManejoQRSimple no reconocida", 502);
    const { cobro: c, imagenQrBase64 } = r.data;
    if (c.estado !== "QR_ACTIVO" || !c.qr || !imagenQrBase64) {
      throw new ErrorManejoQr(`El cobro no quedó con QR activo (${c.estado})`, 502);
    }
    if (centavosDesdeDecimal(c.monto) !== Math.round(s.amountBob * 100)) {
      throw new ErrorManejoQr("ManejoQRSimple devolvió otro monto", 502);
    }
    return {
      transactionId: c.id,
      qrPayload: "",
      qrImage: `data:image/png;base64,${imagenQrBase64}`,
      expiresAt: c.qr.venceEn,
    };
  }

  async getStatus(transactionId: string): Promise<EventoPago> {
    const id = idCobro.parse(transactionId);
    const { datos } = await this.llamar("GET", `/cobros/${encodeURIComponent(id)}`);
    const r = respuestaEstado.safeParse(datos);
    if (!r.success || r.data.cobro.id !== id) throw new ErrorManejoQr("Respuesta de ManejoQRSimple no reconocida", 502);
    return this.evento(r.data.cobro);
  }

  /** Lanza si el cobro está pagado o en revisión: el caso de uso no emite otro QR en ese caso. */
  async cancel(transactionId: string): Promise<void> {
    const id = idCobro.parse(transactionId);
    await this.llamar("POST", `/cobros/${encodeURIComponent(id)}/anular`, { motivo: "QR regenerado desde el sitio" });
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
      throw new Error("Notificación no reconocida");
    }
    const r = aviso.safeParse(json);
    if (!r.success) throw new Error("Notificación no reconocida");
    // Acelerador, no verdad: el caso de uso vuelve a consultar `getStatus` antes de confirmar.
    return this.evento(r.data.cobro);
  }

  private evento(c: Cobro): EventoPago {
    const status = estadoDelSitio(c);
    if (c.estado === "CONFIRMADO" && status !== "paid") {
      // Confirmado por un monto distinto (resolución manual): lo decide una persona, no el sitio.
      console.warn(JSON.stringify({ severity: "WARNING", message: "Cobro confirmado con monto distinto al pedido", cobro: c.id }));
    }
    return {
      transactionId: c.id,
      orderRef: referenciaPedido(c.referenciaExterna),
      status,
      ...(status === "paid" && c.pago ? { paidAt: c.pago.ocurridoEn ?? c.pago.confirmadoEn, amountBob: centavosDesdeDecimal(c.pago.monto) / 100 } : {}),
    };
  }
}
