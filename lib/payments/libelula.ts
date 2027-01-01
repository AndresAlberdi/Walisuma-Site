import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CobroYaPagado, ErrorNegocio } from "../checkout/servicio";
import { fechaBolivia } from "../currency";
import type { CardPaymentProvider, CobroTarjeta, EventoPago, PagoRecibido, SolicitudTarjeta } from "./types";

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
 * Solo se usa con CARD_PAYMENT_PROVIDER=libelula; sin esa variable no se construye.
 */

export type AmbienteLibelula = "local" | "staging" | "production";

export interface OpcionesLibelula {
  /** Llave del comercio. La de pruebas usa la misma URL que la de producción (guía, p. 4). */
  appkey: string;
  /** Secreto propio del sitio para firmar la URL de aviso (`callback_url`). */
  secretoAviso: string;
  /** Va dentro del identificador: dos ambientes con la misma llave no comparten deudas. */
  ambiente: AmbienteLibelula;
  baseUrl?: string;
  /** Dominios (y sus subdominios) a los que se acepta redirigir al cliente. */
  dominiosPasarela?: readonly string[];
  timeoutMs?: number;
  /** Plazo total para crear un cobro, que hace hasta tres llamadas. */
  plazoMs?: number;
  fetch?: typeof fetch;
  reloj?: () => number;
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
const SIN_ESTADO = "No pudimos consultar el estado de su pago con tarjeta. Si ya pagó, no vuelva a pagar: lo verificaremos.";
const USE_QR = "El plazo para pagar con tarjeta venció y todavía no se puede abrir otro. Pague con QR o contáctenos.";
/** Un mismo estado sirve a varias pestañas y sondeos durante este tiempo. */
const REUTILIZAR_MS = 5_000;
/** Un pago ya visto no se deshace: se recuerda más que cualquier consulta que siga en curso. */
const RECORDAR_PAGO_MS = 60_000;
const MAX_RECIENTES = 1_000;
/** Tras estas fallas seguidas de la pasarela se deja de llamar durante la pausa. */
const FALLAS_PARA_PAUSAR = 3;
const PAUSA_MS = 30_000;
/** Fallas del servicio. Un rechazo de una solicitud (4xx) no dice que esté caído. */
const SERVICIO_CAIDO = new Set(["SIN_RESPUESTA", "HTTP", "RESPUESTA_ILEGIBLE"]);
const RUTA_PAGOS = "consultar_pagos";
const URL_API = "https://api.libelula.bo";
const DOMINIOS_PASARELA = ["libelula.bo", "todotix.com"] as const;

// --- Esquemas de lo que responde Libélula (validar en el borde) --------------------------

/** La guía declara booleanos, pero sus ejemplos traen `error: 0` (p. 11 y 32). */
const logico = z
  .union([z.boolean(), z.literal(0), z.literal(1), z.enum(["0", "1", "true", "false"])])
  .transform((v) => v === true || v === 1 || v === "1" || v === "true");

const centavos = z
  .union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d{1,4})?$/)])
  .transform((v) => Math.round(Number(v) * 100));

const cabecera = z.object({ error: logico, mensaje: z.string().nullish() });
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

const MAX_PAGOS = 5_000;

/** CONSULTAR PAGOS (p. 19 a 22). La tabla incluye `moneda`, pero el ejemplo no la trae. */
const listaPagos = z.object({
  datos: z.array(
    z.object({
      identificador: z.union([z.string(), z.number()]).nullish(),
      id_transaccion: z.union([z.string(), z.number()]).nullish(),
      monto_pagado: centavos,
      moneda: z.string().nullish(),
      fecha_pago: z.string().nullish(),
    }),
  ).max(MAX_PAGOS),
});

// --- Identificador del intento -----------------------------------------------------------

const REF_VALIDA = /^[A-Za-z0-9/_-]{3,40}$/;
const INTENTO_VALIDO = /^([lsp])\.([A-Za-z0-9:_-]{3,40})\.(\d{1,12})\.(\d{4})(\d{2})(\d{2})$/;
const PREFIJO: Record<AmbienteLibelula, string> = { local: "l", staging: "s", production: "p" };

function centavosDeBob(amountBob: number): number {
  const c = Math.round(amountBob * 100);
  if (!Number.isSafeInteger(c) || c <= 0) throw new RangeError("Monto a cobrar inválido");
  return c;
}

/**
 * Determinista: el mismo pedido, monto y día de vencimiento dan el mismo identificador. Así un
 * reintento puede reconocer la deuda ya registrada. Que Libélula no cree una segunda deuda con un
 * identificador repetido es un supuesto por comprobar con la llave de pruebas (documento, §4.3).
 */
export function idIntento(ambiente: AmbienteLibelula, orderRef: string, amountBob: number, vence: string): string {
  if (!REF_VALIDA.test(orderRef)) throw new RangeError("Referencia de pedido inválida");
  return [PREFIJO[ambiente], orderRef.replaceAll("/", ":"), centavosDeBob(amountBob), vence.replaceAll("-", "")].join(".");
}

export interface Intento {
  orderRef: string;
  centavos: number;
  /** AAAA-MM-DD */
  vence: string;
}

/** Datos contenidos en un identificador, o `null` si no tiene la forma o el ambiente esperados. */
export function leerIntento(ambiente: AmbienteLibelula, intento: string): Intento | null {
  const m = INTENTO_VALIDO.exec(intento);
  if (!m || m[1] !== PREFIJO[ambiente]) return null;
  return { orderRef: m[2]!.replaceAll(":", "/"), centavos: Number(m[3]), vence: `${m[4]}-${m[5]}-${m[6]}` };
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

/**
 * Fecha de pago de Libélula → ISO, solo si trae hora (algunos ejemplos traen solo el día, p. 32).
 * La guía no indica la zona: se asume la hora de Bolivia.
 */
function fechaPagoIso(texto: string | null | undefined): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?/.exec(texto ?? "");
  if (!m) return undefined;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? ":00"}-04:00`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Quien consulta quizá ya pagó: no se le puede pedir que «intente nuevamente». */
function sinEstado(e: unknown): unknown {
  return e instanceof ErrorLibelula && e.status === 503 ? new ErrorLibelula(SIN_ESTADO, 503, e.codigo) : e;
}

const MAX_RESPUESTA = 256 * 1024;
/** La lista de pagos trae los datos de cada comprador: unos 600 bytes por pago. */
const MAX_LISTA = 2 * 1024 * 1024;

/** Lee el cuerpo con un tope: una respuesta anómala no debe agotar la memoria. */
async function leerJson(r: Response, tope: number): Promise<unknown> {
  const partes: Uint8Array[] = [];
  let total = 0;
  const lector = r.body?.getReader();
  for (let p = await lector?.read(); p && !p.done; p = await lector?.read()) {
    total += p.value.length;
    if (total > tope) {
      await lector?.cancel();
      throw new Error("Respuesta demasiado grande");
    }
    partes.push(p.value);
  }
  // TextDecoder descarta la marca BOM, igual que `Response.json()`.
  return JSON.parse(new TextDecoder().decode(Buffer.concat(partes)));
}

interface OpcionesLlamada {
  plazo?: AbortSignal;
  /** Llama aunque haya una pausa: un aviso auténtico quizá no se repita. */
  urgente?: boolean;
}

// --- Cliente -----------------------------------------------------------------------------

export class LibelulaClient implements CardPaymentProvider {
  readonly id = "libelula";
  readonly medio = "card" as const;
  private readonly recientes = new Map<string, { hasta: number; deuda: Deuda }>();
  private readonly enCurso = new Map<string, Promise<Deuda>>();
  /** Por operación: que falle el registro de cobros no debe frenar la consulta de los pagos. */
  private readonly salud = new Map<string, { fallas: number; pausaHasta: number }>();
  private readonly base: string;
  private readonly dominios: readonly string[];
  private readonly timeoutMs: number;
  private readonly plazoMs: number;
  private readonly fetcher: typeof fetch;
  private readonly reloj: () => number;

  constructor(private readonly o: OpcionesLibelula) {
    if (!o.appkey) throw new Error("Falta el appkey de Libélula");
    if (o.secretoAviso.length < 32) throw new Error("El secreto del aviso de Libélula debe tener al menos 32 caracteres");
    this.base = (o.baseUrl ?? URL_API).replace(/\/+$/, "");
    if (!this.base.startsWith("https://")) throw new Error("La URL de Libélula debe usar https");
    this.dominios = o.dominiosPasarela ?? DOMINIOS_PASARELA;
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.plazoMs = o.plazoMs ?? 25_000;
    this.fetcher = o.fetch ?? fetch;
    this.reloj = o.reloj ?? Date.now;
  }

  /**
   * Registra la deuda (REGISTRAR DEUDA, p. 4 a 11) y devuelve la URL de la pasarela. La respuesta
   * del registro no basta: siempre se consulta qué deuda quedó y se comprueba antes de redirigir.
   */
  async crearCobro(s: SolicitudTarjeta): Promise<CobroTarjeta> {
    const sitio = new URL(s.siteUrl);
    if (sitio.protocol !== "https:") throw new Error("La URL del sitio debe usar https para cobrar con Libélula");
    const esperado = centavosDeBob(s.amountBob);

    const plazo = AbortSignal.timeout(this.plazoMs);
    const ahora = this.reloj();
    if (s.intentoVigente) {
      const vigente = leerIntento(this.o.ambiente, s.intentoVigente);
      // Ignorarlo abriría una segunda deuda sin que nadie lo note.
      if (vigente?.orderRef !== s.orderRef) throw this.falla("El intento vigente no es de esta orden", "INTENTO_INVALIDO", { ref: s.orderRef });
      const deuda = await this.consultar(s.intentoVigente, { plazo });
      if (deuda.pagado) throw new CobroYaPagado(s.intentoVigente);
      // Cerca de la medianoche el vencimiento nuevo cae otro día: sin esto habría dos deudas pagables.
      if (!deuda.deuda_expirada && vigente.centavos === esperado) {
        // Ya pasó su día y Libélula no la da por vencida: quizá aún se pueda pagar, así que no se abre otra.
        if (vigente.vence < fechaBolivia(new Date(ahora))) throw this.falla("Libélula no marca vencida una deuda de otro día", "VENCIMIENTO_DUDOSO", { intento: s.intentoVigente }, USE_QR);
        return this.cobro(s.intentoVigente, vigente, deuda);
      }
    }

    const vence = fechaBolivia(new Date(ahora + s.expiresInMinutes * 60_000));
    const intento = idIntento(this.o.ambiente, s.orderRef, s.amountBob, vence);
    const { cab } = await this.llamar("registrar", {
      email_cliente: s.email,
      // La tabla (p. 5) lo llama `identificador_deuda`; todos los ejemplos y las consultas, `identificador`.
      identificador: intento,
      fecha_vencimiento: vence,
      descripcion: `Pedido ${s.orderRef}`,
      callback_url: new URL(rutaAviso(intento, this.o.secretoAviso), sitio).href,
      // Sin el token del pedido: esta dirección la recibe un tercero.
      url_retorno: new URL(`/pago/pedido/${encodeURIComponent(s.orderRef)}/?retorno=tarjeta`, sitio).href,
      moneda: "BOB",
      emite_factura: false,
      // Una sola línea con el total: el monto no depende de cómo redondee la pasarela cada ítem.
      lineas_detalle_deuda: [{ concepto: `Pedido ${s.orderRef}`, cantidad: 1, costo_unitario: esperado / 100 }],
    }, { plazo });
    // Un rechazo puede deberse a que la deuda ya existe: lo decide la consulta.
    if (cab.error) this.registrar("WARNING", "Libélula rechazó el registro de la deuda", { intento, mensaje: this.limpiar(cab.mensaje) });
    const deuda = await this.consultar(intento, { plazo });
    if (deuda.pagado) throw new CobroYaPagado(intento);
    return this.cobro(intento, { orderRef: s.orderRef, centavos: esperado, vence }, deuda);
  }

  private cobro(intento: string, datos: Intento, deuda: Deuda): CobroTarjeta {
    if (deuda.deuda_expirada || deuda.moneda !== "BOB" || deuda.valor_total !== datos.centavos) {
      throw this.falla("La deuda registrada no coincide con el cobro", "DEUDA_DISTINTA", { intento }, deuda.deuda_expirada ? USE_QR : undefined);
    }
    return {
      transactionId: intento,
      redirectUrl: this.urlPasarela(deuda.url_pasarela_pagos, intento),
      expiresAt: new Date(`${datos.vence}T23:59:59-04:00`).toISOString(),
    };
  }

  /**
   * Estado real de un intento (CONSULTAR DEUDAS POR IDENTIFICADOR, p. 34 a 38). Solo es `paid` si
   * la moneda y el monto son los del cobro; si no, va con `inReview` para que lo vea una persona.
   * El estado se reutiliza unos segundos y las consultas simultáneas se unen. `amountBob` es el valor total de la deuda: el monto
   * abonado solo lo informa CONSULTAR PAGOS (p. 22), que usa `pagosRecibidos`.
   */
  getStatus(transactionId: string): Promise<EventoPago> {
    return this.estado(transactionId, () => this.deudaReciente(transactionId));
  }

  consultarAhora(transactionId: string): Promise<EventoPago> {
    return this.estado(transactionId, () => {
      // Una consulta iniciada antes de esta quizá no vea el pago: nadie más debe unirse a ella.
      this.enCurso.delete(transactionId);
      return this.consultar(transactionId, { urgente: true });
    });
  }

  /**
   * Pagos recibidos, agrupados por intento, según CONSULTAR PAGOS (p. 19 a 22). La guía no dice en qué zona horaria
   * van las fechas: se piden días enteros de Bolivia y uno más al final, y por eso pueden venir pagos de más.
   */
  async pagosRecibidos(desde: Date, hasta: Date, plazo?: AbortSignal): Promise<PagoRecibido[]> {
    const { cab, datos } = await this.llamar(RUTA_PAGOS, {
      fecha_inicial: `${fechaBolivia(desde)} 00:00:00`,
      fecha_final: `${fechaBolivia(new Date(hasta.getTime() + 86_400_000))} 23:59:59`,
    }, { plazo });
    // La guía no dice cómo responde cuando no hay pagos: un error nunca se toma por «ninguno».
    if (cab.error) throw this.falla("Libélula no devolvió los pagos", "PAGOS_RECHAZADOS", {
      // Los demás servicios no traen datos del comprador; este sí.
      mensaje: this.limpiar(cab.mensaje)?.replace(/\d{5,}/g, "[número]"),
    });
    const r = listaPagos.safeParse(datos);
    if (!r.success) throw this.falla("Respuesta de Libélula con forma inesperada", "RESPUESTA_INVALIDA", { ruta: RUTA_PAGOS });
    const lista = r.data.datos;
    // «24 pagos encontrados.» (p. 20). La guía no menciona páginas ni un tope: si faltan, se nota aquí.
    const anunciados = /^\s*(\d+) pagos?\b/i.exec(cab.mensaje ?? "")?.[1];
    if (!anunciados) this.registrar("WARNING", "Libélula no dijo cuántos pagos trae la lista: no se puede saber si está completa", { recibidos: lista.length });
    else if (Number(anunciados) !== lista.length) {
      throw this.falla("La lista de pagos de Libélula está incompleta", "PAGOS_INCOMPLETOS", { anunciados: Number(anunciados), recibidos: lista.length });
    }

    const vistos = new Map<string, number>();
    const pagos = new Map<string, PagoRecibido>();
    let deOtroAmbiente = 0;
    let repetidas = 0;
    for (const [n, p] of lista.entries()) {
      // Solo se descarta una fila idéntica: `id_transaccion` podría ser de la deuda y no de cada pago.
      const fila = JSON.stringify([p.id_transaccion, p.identificador, p.fecha_pago, p.monto_pagado, p.moneda ?? "BOB"]);
      const veces = vistos.get(fila) ?? 0;
      if (p.id_transaccion && veces) {
        repetidas++;
        continue;
      }
      vistos.set(fila, veces + 1);
      const intento = String(p.identificador ?? "");
      const i = leerIntento(this.o.ambiente, intento);
      // Los ambientes de prueba comparten llave. En producción no debe haber ninguno: se avisa.
      if (!i && this.o.ambiente !== "production" && INTENTO_VALIDO.test(intento)) {
        deOtroAmbiente++;
        continue;
      }
      const amountBob = p.moneda && p.moneda !== "BOB" ? undefined : p.monto_pagado / 100;
      const huella = createHash("sha256").update(`${fila}${veces}`).digest("hex").slice(0, 12);
      const abono = { huella, amountBob, paidAt: fechaPagoIso(p.fecha_pago) };
      if (!i) {
        // El identificador es de otro sistema y podría ser un dato personal: se informa el de Libélula.
        pagos.set(`ajeno ${n}`, { transactionId: p.id_transaccion == null ? undefined : String(p.id_transaccion), abonos: [abono] });
        continue;
      }
      const previo = pagos.get(intento);
      if (previo) previo.abonos.push(abono);
      else pagos.set(intento, { transactionId: intento, orderRef: i.orderRef, requestedBob: i.centavos / 100, abonos: [abono] });
    }
    // La guía no promete un orden.
    for (const { abonos } of pagos.values()) abonos.sort((a, b) => (a.paidAt ?? "").localeCompare(b.paidAt ?? ""));
    if (repetidas) this.registrar("WARNING", "Libélula repitió filas idénticas en la lista de pagos", { cantidad: repetidas });
    if (deOtroAmbiente) console.log(JSON.stringify({ severity: "INFO", message: "Pagos de otro ambiente de prueba, sin revisar", proveedor: this.id, cantidad: deOtroAmbiente }));
    return [...pagos.values()];
  }

  private async estado(transactionId: string, leer: () => Promise<Deuda>): Promise<EventoPago> {
    const i = leerIntento(this.o.ambiente, transactionId);
    if (!i) throw new ErrorLibelula("Transacción no reconocida", 400, "INTENTO_INVALIDO");
    try {
      return this.evento(transactionId, i, await leer());
    } catch (e) {
      throw sinEstado(e);
    }
  }

  avisoAutentico(transactionId: string, firma: string): boolean {
    return avisoValido(transactionId, firma, this.o.secretoAviso) && leerIntento(this.o.ambiente, transactionId) !== null;
  }

  refDe(transactionId: string): string | undefined {
    return leerIntento(this.o.ambiente, transactionId)?.orderRef;
  }

  private deudaReciente(intento: string): Promise<Deuda> {
    const r = this.recientes.get(intento);
    if (r && this.reloj() < r.hasta) return Promise.resolve(r.deuda);
    let p = this.enCurso.get(intento);
    if (!p) {
      const nueva = this.consultar(intento).finally(() => {
        if (this.enCurso.get(intento) === nueva) this.enCurso.delete(intento);
      });
      this.enCurso.set(intento, (p = nueva));
    }
    return p;
  }

  private recordar(intento: string, deuda: Deuda) {
    const previa = this.recientes.get(intento);
    // Una consulta lenta, anterior al pago, no debe tapar el pago que ya se vio.
    if (previa?.deuda.pagado && !deuda.pagado && this.reloj() < previa.hasta) return;
    if (this.recientes.size >= MAX_RECIENTES) this.recientes.clear();
    this.recientes.set(intento, { hasta: this.reloj() + (deuda.pagado ? RECORDAR_PAGO_MS : REUTILIZAR_MS), deuda });
  }

  private evento(transactionId: string, i: Intento, d: Deuda): EventoPago {
    const { orderRef } = i;
    if (!d.pagado) return { transactionId, orderRef, status: d.deuda_expirada ? "expired" : "pending" };
    const pago = { transactionId, orderRef, paidAt: fechaPagoIso(d.fecha_pago), requestedBob: i.centavos / 100 };
    if (d.moneda !== "BOB") {
      // El monto no está en bolivianos: no se informa como si lo estuviera.
      this.registrar("WARNING", "Libélula informa un pago en otra moneda", { intento: transactionId });
      return { ...pago, status: "pending", inReview: true };
    }
    const amountBob = d.valor_total / 100;
    return d.valor_total === i.centavos ? { ...pago, status: "paid", amountBob } : { ...pago, status: "pending", inReview: true, amountBob };
  }

  private async consultar(intento: string, o: OpcionesLlamada = {}): Promise<Deuda> {
    const { cab, datos } = await this.llamar("consultar_deudas/por_identificador", { identificador: intento }, o);
    // Un error de consulta nunca se interpreta como «no pagado»: se informa y se reintenta después.
    if (cab.error) throw this.falla("Libélula no devolvió la deuda", "CONSULTA_RECHAZADA", { intento, mensaje: this.limpiar(cab.mensaje) });
    const r = consulta.safeParse(datos);
    if (!r.success) throw this.falla("Respuesta de Libélula con forma inesperada", "RESPUESTA_INVALIDA", { intento });
    if (r.data.datos.identificador !== intento) throw this.falla("Libélula devolvió otra deuda", "DEUDA_AJENA", { intento });
    this.recordar(intento, r.data.datos);
    return r.data.datos;
  }

  /** Con la pasarela caída, deja de llamar un rato: cada solicitud esperaría hasta agotar su tiempo. */
  private async llamar(ruta: string, cuerpo: Record<string, unknown>, { plazo, urgente }: OpcionesLlamada = {}) {
    const salud = this.salud.get(ruta) ?? { fallas: 0, pausaHasta: 0 };
    this.salud.set(ruta, salud);
    if (!urgente && this.reloj() < salud.pausaHasta) throw new ErrorLibelula(NO_DISPONIBLE, 503, "EN_PAUSA");
    try {
      const r = await this.pedir(ruta, cuerpo, plazo);
      salud.fallas = 0;
      return r;
    } catch (e) {
      const caido = e instanceof ErrorLibelula && SERVICIO_CAIDO.has(e.codigo);
      if (caido && ++salud.fallas >= FALLAS_PARA_PAUSAR) salud.pausaHasta = this.reloj() + PAUSA_MS;
      throw e;
    }
  }

  private async pedir(ruta: string, cuerpo: Record<string, unknown>, plazo?: AbortSignal) {
    let r: Response;
    try {
      r = await this.fetcher(`${this.base}/rest/deuda/${ruta}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ appkey: this.o.appkey, ...cuerpo }),
        // El cuerpo lleva el appkey: no se reenvía a otra dirección.
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(plazo ? [plazo] : [])]),
      });
    } catch {
      throw this.falla("Libélula no respondió", "SIN_RESPUESTA", { ruta });
    }
    if (!r.ok) throw this.falla("Libélula respondió con error HTTP", r.status >= 500 || r.status === 429 ? "HTTP" : "HTTP_RECHAZO", { ruta, status: r.status });
    let datos: unknown;
    try {
      datos = await leerJson(r, ruta === RUTA_PAGOS ? MAX_LISTA : MAX_RESPUESTA);
    } catch {
      throw this.falla("Libélula respondió sin JSON legible", "RESPUESTA_ILEGIBLE", { ruta });
    }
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

  private falla(motivo: string, codigo: string, datos: Record<string, unknown>, mensaje = NO_DISPONIBLE): ErrorLibelula {
    this.registrar("ERROR", motivo, { codigo, ...datos });
    return new ErrorLibelula(mensaje, 503, codigo);
  }

  private registrar(severity: "WARNING" | "ERROR", message: string, datos: Record<string, unknown>) {
    console.warn(JSON.stringify({ severity, message, proveedor: this.id, ...datos }));
  }

  /** El mensaje de la pasarela es texto ajeno: se recorta y se le quitan la llave, los correos y la firma del aviso. */
  private limpiar(mensaje: string | null | undefined): string | undefined {
    return mensaje
      ?.replaceAll(this.o.appkey, "[llave]")
      // Después de quitar la llave, para no dejar un trozo de ella; antes de buscar correos, que es costoso.
      .slice(0, 2_000)
      .replace(/[^\s@]+@[^\s@]+/g, "[correo]")
      .replace(/[0-9a-f]{64}/gi, "[firma]")
      .slice(0, 200);
  }
}
