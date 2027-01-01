import { createHash } from "node:crypto";
import { firmarAviso } from "@/lib/payments/manejoqr";

/**
 * ManejoQRSimple simulado: implementa en memoria el contrato `/api/v1` para consumidores
 * (`docs/10-contrato-consumidores.md` de ManejoQRSimple) con sus reglas: token Bearer,
 * idempotencia por referencia externa (id `cons-<sha256>`), 409 si cambia el importe,
 * anulación solo desde estados anulables, imagen que puede faltar en la creación y errores
 * con `{ error: { codigo } }`. Nunca se apunta a uno real.
 */

export const TOKEN_FALSO = "t".repeat(40);
export const SECRETO_AVISO_FALSO = "a".repeat(40);
export const URL_FALSA = "https://mqs.prueba.invalid";

interface CobroFalso {
  id: string;
  referenciaExterna: string;
  estado: string;
  monto: string;
  concepto: string;
  creadoEn: string;
  venceEn: string;
  pago: { confirmadoEn: string; ocurridoEn: string; monto: string; riel: string; confirmadoPor: string } | null;
}

export interface Pedido {
  metodo: string;
  ruta: string;
  autorizacion: string | null;
  cuerpo: unknown;
}

export class ManejoQrFalso {
  readonly cobros = new Map<string, CobroFalso>();
  readonly pedidos: Pedido[] = [];
  /** Respuesta forzada para la próxima llamada (simula fallas del servicio o del banco). */
  falla: { status: number; codigo: string } | "red" | null = null;
  /** Con `false`, la creación responde `imagenQrBase64: null` (PNG no archivado). */
  conImagen = true;
  /** Respuestas de anulación forzadas por id de cobro. */
  readonly anulacionFalla = new Map<string, { status: number; codigo: string }>();
  /** Cobros vencidos que el banco ya informa pagados: solo se descubre al volver a consultarlo. */
  readonly pagosTardios = new Set<string>();
  /** Próximas consultas de un cobro confirmado que no traen `pago`: ManejoQRSimple no pudo leer su evidencia. */
  sinDatosDelPago = 0;

  constructor(private readonly reloj: () => number = Date.now) {}

  readonly fetch: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada));
    const metodo = init?.method ?? "GET";
    const cuerpo = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const autorizacion = new Headers(init?.headers).get("authorization");
    this.pedidos.push({ metodo, ruta: url.pathname, autorizacion, cuerpo });
    if (this.falla === "red") {
      this.falla = null;
      throw new TypeError("fetch failed");
    }
    if (this.falla) {
      const f = this.falla;
      this.falla = null;
      return this.error(f.status, f.codigo);
    }
    if (autorizacion !== `Bearer ${TOKEN_FALSO}`) return this.error(401, "NO_AUTORIZADO");
    const ruta = url.pathname.replace(/^\/api\/v1/, "");
    if (metodo === "POST" && ruta === "/cobros") return this.crear(cuerpo as Record<string, unknown>);
    let m = /^\/cobros\/([^/]+)$/.exec(ruta);
    if (metodo === "GET" && m) return this.estado(decodeURIComponent(m[1]));
    m = /^\/cobros\/([^/]+)\/qr$/.exec(ruta);
    if (metodo === "GET" && m) {
      const c = this.cobros.get(decodeURIComponent(m[1]));
      return c ? Response.json({ imagenQrBase64: "iVBORw0KGgo=", venceEn: c.venceEn }) : this.error(404, "SIN_IMAGEN");
    }
    m = /^\/cobros\/([^/]+)\/anular$/.exec(ruta);
    if (metodo === "POST" && m) return this.anular(decodeURIComponent(m[1]));
    return this.error(404, "NO_ENCONTRADO");
  };

  /** El banco informa el pago y ManejoQRSimple lo concilia. */
  pagar(id: string, monto?: string, confirmadoPor = "automatico", riel = "api-baneco") {
    const c = this.cobros.get(id)!;
    const ahora = new Date(this.reloj()).toISOString();
    c.estado = "CONFIRMADO";
    c.pago = { confirmadoEn: ahora, ocurridoEn: ahora, monto: monto ?? c.monto, riel, confirmadoPor };
  }

  /** Cuerpo y cabecera del aviso `cobro.confirmado`, firmado como lo hace ManejoQRSimple. */
  aviso(id: string, secreto = SECRETO_AVISO_FALSO, t = Math.floor(this.reloj() / 1000)) {
    const c = this.cobros.get(id)!;
    const cuerpo = JSON.stringify({ evento: "cobro.confirmado", idEvento: c.id, cobro: this.vista(c) });
    return { cuerpo, headers: new Headers({ "content-type": "application/json", "x-mqs-firma": firmarAviso(cuerpo, secreto, t) }) };
  }

  private crear(b: Record<string, unknown>): Response {
    if (
      typeof b.referenciaExterna !== "string" ||
      !/^[A-Za-z0-9:_.-]{1,120}$/.test(b.referenciaExterna) ||
      typeof b.concepto !== "string" ||
      b.concepto.length > 100 ||
      typeof b.monto !== "string" ||
      !/^\d+(\.\d{1,2})?$/.test(b.monto) ||
      (b.horasDeVigencia !== undefined && (!Number.isInteger(b.horasDeVigencia) || (b.horasDeVigencia as number) <= 0))
    ) {
      return this.error(400, "CUERPO_INVALIDO");
    }
    const existente = [...this.cobros.values()].find((c) => c.referenciaExterna === b.referenciaExterna);
    if (existente) {
      if (existente.monto !== b.monto) return this.error(409, "IMPORTE_DISTINTO_CON_MISMA_REFERENCIA");
      return Response.json({ cobro: this.vista(existente), imagenQrBase64: this.conImagen ? "iVBORw0KGgo=" : null }, { status: 200 });
    }
    const ahora = this.reloj();
    const c: CobroFalso = {
      id: `cons-${createHash("sha256").update(`walisuma:${b.referenciaExterna}`).digest("hex")}`,
      referenciaExterna: b.referenciaExterna,
      estado: "QR_ACTIVO",
      monto: b.monto,
      concepto: b.concepto,
      creadoEn: new Date(ahora).toISOString(),
      venceEn: new Date(ahora + ((b.horasDeVigencia as number | undefined) ?? 72) * 3_600_000).toISOString(),
      pago: null,
    };
    this.cobros.set(c.id, c);
    return Response.json({ cobro: this.vista(c), imagenQrBase64: this.conImagen ? "iVBORw0KGgo=" : null }, { status: 201 });
  }

  private estado(id: string): Response {
    const c = this.cobros.get(id);
    if (!c) return this.error(404, "NO_ENCONTRADO");
    const sinPago = c.estado === "CONFIRMADO" && this.sinDatosDelPago > 0;
    if (sinPago) this.sinDatosDelPago--;
    return Response.json({ cobro: { ...this.vista(c), ...(sinPago ? { pago: null } : {}) } });
  }

  private anular(id: string): Response {
    const c = this.cobros.get(id);
    if (!c) return this.error(404, "NO_ENCONTRADO");
    const forzada = this.anulacionFalla.get(id);
    if (forzada) return this.error(forzada.status, forzada.codigo);
    if (c.estado === "CONFIRMADO") return this.error(409, "PAGADO_NO_SE_ANULA");
    if (c.estado !== "ANULADO" && !["BORRADOR", "QR_ACTIVO", "VENCIDO"].includes(c.estado)) {
      return this.error(409, `TRANSICION_${c.estado}_A_ANULADO`);
    }
    if (c.estado === "VENCIDO" && this.pagosTardios.has(id)) {
      c.estado = "EN_REVISION";
      return this.error(409, "PAGO_TARDIO_EN_REVISION");
    }
    c.estado = "ANULADO";
    return Response.json({ resultado: "ANULADO", cobro: this.vista(c) });
  }

  private vista(c: CobroFalso) {
    return {
      id: c.id,
      referenciaExterna: c.referenciaExterna,
      estado: c.estado,
      monto: c.monto,
      moneda: "BOB",
      concepto: c.concepto,
      creadoEn: c.creadoEn,
      qr: { version: 1, venceEn: c.venceEn, imagenDisponible: true },
      pago: c.pago,
    };
  }

  private error(status: number, codigo: string): Response {
    return Response.json({ error: { codigo, mensaje: "simulado", detalle: {} } }, { status });
  }
}
