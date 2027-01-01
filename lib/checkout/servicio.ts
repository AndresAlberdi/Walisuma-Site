import { z } from "zod";
import { guardarYAvisar, registrarAlerta } from "../alertas";
import { cotizar } from "../commerce/catalog";
import type { Catalog, CommerceProvider, CreateOrderInput, ExchangeRate, MotivoRevision, Order } from "../commerce/types";
import { MENSAJE_TASA_VENCIDA, usdABob } from "../currency";
import { qrComoDataUrl } from "../qr";
import type { CardPaymentProvider, EventoPago, ProveedorPago, QrEmitido, QrPaymentProvider } from "../payments/types";
import { permitir } from "../security/rate-limit";

/**
 * Flujo de compra con pago QR:
 *   1. Cotizar el carrito con precios del catálogo (servidor).
 *   2. Crear la orden en el origen (Odoo: sale.order en borrador).
 *   3. Convertir el total USD a BOB con el tipo de cambio vigente.
 *   4. Emitir el QR por el monto en BOB y registrar la transacción en la orden.
 *   5. Confirmar la orden cuando el proveedor informe el pago (consulta o webhook).
 *
 * Un pago real que no puede confirmar la orden (anulada, otro cobro vigente, otro monto) nunca se
 * descarta: queda registrado en la orden para que lo revise una persona.
 */

export class ErrorNegocio extends Error {
  /** El proveedor o el banco no respondieron: no es un rechazo. */
  readonly sinRespuesta: boolean = false;
  constructor(
    message: string,
    readonly status = 400,
    readonly detalles?: unknown,
  ) {
    super(message);
    this.name = "ErrorNegocio";
  }
}

/** El cobro que se iba a ofrecer ya tiene dinero: hay que verificarlo, no cobrar de nuevo. */
export class CobroYaPagado extends ErrorNegocio {
  readonly codigo = "YA_PAGADA";
  constructor(readonly transactionId: string) {
    super("La orden ya fue pagada", 409);
    this.name = "CobroYaPagado";
  }
}

export interface Dependencias {
  commerce: CommerceProvider;
  payments: QrPaymentProvider;
  /** Proveedor que emitió un cobro, por su id. Sin indicar, solo se conoce el del QR. */
  proveedorPago?: (id: string) => ProveedorPago | null;
  /** Cobro con tarjeta. Ausente o `null`: apagado. */
  tarjeta?: { proveedor: CardPaymentProvider; siteUrl: string } | null;
  catalogo: () => Promise<Catalog>;
  envios: { id: string; label: string; priceUsd: number }[];
  minutosQr: number;
  /** Pedidos sin pagar de la última hora con los que se deja de admitir otros. Sin indicar, 40. */
  maxPedidosPendientes?: number;
}

const texto = (max: number) => z.string().trim().max(max);

export const esquemaItems = z
  .array(
    z.object({
      productId: z.string().min(1).max(40),
      variantId: z.string().min(1).max(40).nullable(),
      options: z.record(z.string().max(40), z.string().max(80)).optional(),
      quantity: z.number().int().min(1).max(10),
    }),
  )
  .min(1)
  .max(30);

export const esquemaCheckout = z.object({
  items: esquemaItems,
  shippingId: z.string().min(1).max(40),
  customer: z.object({
    name: texto(120).min(3),
    email: z.email().max(160),
    phone: texto(30).regex(/^[+0-9 ()-]{6,30}$/, "Teléfono inválido"),
    documentId: texto(30).optional(),
    address: texto(240).optional(),
    city: texto(80).optional(),
    notes: texto(500).optional(),
  }),
  acceptTerms: z.literal(true),
});

export type EntradaCheckout = z.infer<typeof esquemaCheckout>;

export interface QrParaCliente {
  transactionId: string;
  image: string;
  amountBob: number;
  rate: number;
  rateSource: string;
  /** Fecha de vigencia de la tasa (AAAA-MM-DD), si se conoce. */
  rateDate: string | null;
  expiresAt: string;
  simulated: boolean;
}

/** Monto a cobrar en BOB según la moneda en que el origen expresa la orden. */
export function montoEnBob(orden: Pick<Order, "total" | "currency">, usdToBob: number): number {
  if (orden.currency === "BOB") return Math.round(orden.total * 100) / 100;
  if (orden.currency === "USD") return usdABob(orden.total, usdToBob);
  throw new ErrorNegocio(`Moneda de orden no soportada para QR: ${orden.currency}`, 500);
}

export function separarReferenciaPago(ref: string | null): { proveedor: string; tx: string } | null {
  if (!ref) return null;
  const i = ref.indexOf(":");
  return i > 0 ? { proveedor: ref.slice(0, i), tx: ref.slice(i + 1) } : null;
}

function registrar(severity: "WARNING" | "ERROR", message: string, datos: Record<string, unknown>) {
  console.warn(JSON.stringify({ severity, message, ...datos }));
}

function proveedorDe(d: Dependencias, id: string): ProveedorPago | null {
  return d.payments.id === id ? d.payments : (d.proveedorPago?.(id) ?? null);
}

const centavos = (monto: number) => Math.round(monto * 100);

const hayDinero = (p: EventoPago) => p.status === "paid" || Boolean(p.inReview);

/** Sin alguno de los dos montos no hay forma de comprobar el pago: no coincide. */
function montoCoincide(p: EventoPago): boolean {
  return !p.inReview && p.amountBob != null && p.requestedBob != null && centavos(p.amountBob) === centavos(p.requestedBob);
}

/** Registra en la orden un pago que no la confirma. Lanza si no pudo: quien llama debe reintentar. */
async function registrarSinAplicar(d: Dependencias, ref: string, proveedor: ProveedorPago, pago: EventoPago, reason: MotivoRevision) {
  await guardarYAvisar({ ref, proveedor: proveedor.id, tx: pago.transactionId, motivo: reason }, () =>
    d.commerce.recordUnmatchedPayment(ref, {
      provider: proveedor.id,
      medio: proveedor.medio,
      transactionId: pago.transactionId,
      amountBob: pago.amountBob,
      requestedBob: pago.requestedBob,
      paidAt: pago.paidAt,
      reason,
    }),
  );
}

function exigirVigente(tasa: ExchangeRate): ExchangeRate {
  if (tasa.stale) throw new ErrorNegocio(MENSAJE_TASA_VENCIDA, 503);
  return tasa;
}

const tasaParaCobrar = async (d: Dependencias) => exigirVigente(await d.commerce.getExchangeRate());

const EN_REVISION = "Recibimos un pago que está en revisión. No vuelva a pagar: le contactaremos.";

function exigirPendiente(orden: Order) {
  if (orden.status !== "pending_payment") throw new ErrorNegocio("La orden ya no admite pagos", 409);
}

function montoACobrar(orden: Order, tasa: ExchangeRate): number {
  const amountBob = montoEnBob(orden, tasa.usdToBob);
  if (amountBob <= 0) throw new ErrorNegocio("El total de la orden no es cobrable", 422);
  return amountBob;
}

type CobroAnterior = NonNullable<ReturnType<typeof separarReferenciaPago>>;

/**
 * Antes de emitir otro cobro: comprueba que el vigente no tenga dinero y lo anula. Si no puede, lanza.
 * Única excepción: el cobro ya figuraba vencido y el banco no respondió al verificarlo otra vez. Ahí
 * lo devuelve, para que `guardarCobro` avise al entregar el cobro nuevo.
 * `siSigueActivo` corre antes de anular un cobro que todavía se puede pagar: si lanza, se conserva.
 */
async function liberarCobroVigente(d: Dependencias, orden: Order, siSigueActivo?: () => Promise<unknown>): Promise<CobroAnterior | null> {
  const anterior = separarReferenciaPago(orden.paymentReference);
  if (anterior) {
    const emisor = proveedorDe(d, anterior.proveedor);
    if (!emisor) {
      // No se puede saber si ese cobro ya se pagó: emitir otro arriesga cobrar dos veces.
      registrarAlerta("cobro_por_verificar", { ref: orden.ref, ...anterior, motivo: "proveedor_no_configurado" });
      throw new ErrorNegocio("Este pedido tiene un pago en revisión. Contáctenos para completarlo.", 409);
    }
    // Un estado de hace unos segundos podría ocultar un pago y llevar a cobrar dos veces.
    const leer = () => emisor.consultarAhora?.(anterior.tx) ?? emisor.getStatus(anterior.tx);
    const exigirSinDinero = async (estado: EventoPago) => {
      if (hayDinero(estado) && !montoCoincide(estado)) {
        await registrarSinAplicar(d, orden.ref, emisor, estado, "monto_distinto");
        throw new ErrorNegocio(EN_REVISION, 409);
      }
      if (estado.status === "paid") throw new ErrorNegocio("La orden ya fue pagada", 409);
    };
    const estado = await leer();
    await exigirSinDinero(estado);
    if (estado.status === "pending") await siSigueActivo?.();
    try {
      await emisor.cancel?.(anterior.tx);
    } catch (e) {
      // Al anular, el proveedor pudo descubrir un pago: se anota ahora, aunque el cliente cierre la página.
      const despues = await leer().catch(() => null);
      if (!despues) throw e;
      await exigirSinDinero(despues);
      if (!(e instanceof ErrorNegocio && e.sinRespuesta) || estado.status !== "expired") throw e;
      // Sin respuesta, pero sí quedó anulado: está verificado.
      if (despues.status === "failed") return null;
      if (despues.status !== "expired") throw e;
      return anterior;
    }
  }
  return null;
}

/** Guarda el cobro nuevo en la orden. Avisa si el anterior, vencido, quedó sin verificar con el banco. */
async function guardarCobro(d: Dependencias, orden: Order, cobro: Parameters<CommerceProvider["attachPayment"]>[1], sinVerificar: CobroAnterior | null) {
  const avisar = () => sinVerificar && registrarAlerta("cobro_por_verificar", { ref: orden.ref, ...sinVerificar, motivo: "vencido_sin_verificar" });
  try {
    await d.commerce.attachPayment(orden.ref, cobro);
  } catch (e) {
    // Quizá se guardó y solo se perdió la respuesta: el próximo intento ya no miraría el cobro anterior.
    const actual = sinVerificar && (await d.commerce.getOrder(orden.ref).catch(() => null));
    if (actual?.paymentReference !== orden.paymentReference) avisar();
    throw e;
  }
  avisar();
}

/**
 * Crear un cobro tarda: mientras tanto el pedido pudo pagarse, anularse o cambiar de cobro en otra ventana.
 * Devuelve si `nueva` ya quedó guardada por otra solicitud; lanza si el pedido cambió. Esto reduce el riesgo
 * de cobrar dos veces; eliminarlo exige un candado (docs/PAGOS-TARJETA.md §8, C5).
 */
async function releerPedido(d: Dependencias, orden: Order, nueva: string): Promise<boolean> {
  const actual = await d.commerce.getOrder(orden.ref);
  if (actual) exigirPendiente(actual);
  if (actual?.paymentReference === nueva) return true;
  if (actual?.paymentReference !== orden.paymentReference) {
    throw new ErrorNegocio("Este pedido cambió en otra ventana. Actualice la página antes de pagar.", 409);
  }
  return false;
}

/** QR que se emiten por pedido, contando el primero. Volver a entregar el vigente no suma. */
export const MAX_QR_POR_PEDIDO = 5;

/**
 * Cuántos QR se le emitieron al pedido; lanza si ya no le quedan. Los cuenta en sus notas: el tope
 * sobrevive a reinicios y vale para todas las instancias.
 */
async function exigirCupoQr(d: Dependencias, orden: Order): Promise<number> {
  // Sin cobro previo es su primer QR.
  if (!orden.paymentReference) return 0;
  const { emitidos } = await d.commerce.cobrosAnotados(orden.ref);
  // Dos solicitudes a la vez pueden anotar el mismo QR: cuenta una. Una nota que no se entiende, también.
  const distintos = new Set<string | number>(emitidos.flatMap((c, i) => (c.medio === "qr" ? [c.tx ? `${c.proveedor}:${c.tx}` : i] : [])));
  // La nota del QR puede haber fallado; la referencia, no.
  if (orden.paymentReference.startsWith(`${d.payments.id}:`)) distintos.add(orden.paymentReference);
  if (distintos.size < MAX_QR_POR_PEDIDO) return distintos.size;
  registrar("WARNING", "Tope de QR del pedido alcanzado", { ref: orden.ref });
  throw new ErrorNegocio(`Este pedido ya usó todos sus códigos QR. Si el último sigue vigente, todavía puede pagarlo. Si no, ${d.tarjeta ? "pague con tarjeta o contáctenos" : "contáctenos"} para completar el pedido.`, 429);
}

/**
 * El QR vigente del pedido, si todavía se puede pagar por el monto de hoy. Volver a pedirlo no gasta el
 * cupo de emisiones, que es de todos los compradores. Ante cualquier duda devuelve `null` y se sigue el
 * camino completo, que verifica el cobro anterior antes de emitir otro.
 */
async function recuperarQrVigente(d: Dependencias, orden: Order): Promise<QrParaCliente | null> {
  const anterior = separarReferenciaPago(orden.paymentReference);
  if (!d.payments.recuperarQr || anterior?.proveedor !== d.payments.id) return null;
  try {
    const tasa = await tasaParaCobrar(d);
    const amountBob = montoACobrar(orden, tasa);
    const qr = await d.payments.recuperarQr(anterior.tx, amountBob);
    return qr && (await qrParaCliente(d, qr, amountBob, tasa));
  } catch (e) {
    registrar("WARNING", "No se pudo recuperar el QR vigente", { ref: orden.ref, error: (e as Error).message });
    return null;
  }
}

async function qrParaCliente(d: Dependencias, qr: QrEmitido, amountBob: number, tasa: ExchangeRate): Promise<QrParaCliente> {
  return {
    transactionId: qr.transactionId,
    image: qr.qrImage ?? (await qrComoDataUrl(qr.qrPayload)),
    amountBob,
    rate: tasa.usdToBob,
    rateSource: tasa.source,
    rateDate: tasa.effectiveDate,
    expiresAt: qr.expiresAt,
    simulated: d.payments.id === "mock",
  };
}

/** Entrega el QR vigente si aún sirve; si no, verifica y anula el anterior y emite uno nuevo. */
export async function emitirQr(d: Dependencias, orden: Order, tasaVigente?: ExchangeRate): Promise<QrParaCliente> {
  exigirPendiente(orden);
  const vigente = await recuperarQrVigente(d, orden);
  if (vigente) return vigente;
  // Sin cupo, un QR que todavía se puede pagar no se anula. Uno vencido sí, y el rechazo va después: al
  // anularlo se descubre un pago tardío.
  let cupo: Promise<number> | undefined;
  const revisarCupo = () => (cupo ??= exigirCupoQr(d, orden));
  const sinVerificar = await liberarCobroVigente(d, orden, revisarCupo);
  const emitidos = await revisarCupo();
  const tasa = tasaVigente ? exigirVigente(tasaVigente) : await tasaParaCobrar(d);
  const amountBob = montoACobrar(orden, tasa);
  // Dos solicitudes a la vez comparten la clave y reciben un solo QR. Al volver de la tarjeta, cuya
  // transacción puede ser siempre la misma, la cuenta evita repetir la clave de un QR ya anulado.
  const anterior = orden.paymentReference;
  const idempotencyKey = !anterior ? "inicial" : anterior.startsWith(`${d.payments.id}:`) ? anterior : `${anterior}:${emitidos}`;
  const qr = await d.payments.createQr({
    orderRef: orden.ref,
    amountBob,
    description: `Walisuma ${orden.ref}`,
    expiresInMinutes: d.minutosQr,
    idempotencyKey,
  });
  const guardado = await releerPedido(d, orden, `${d.payments.id}:${qr.transactionId}`).catch(async (e) => {
    // Nadie vio este QR, pero se podría pagar. Si Odoo no respondió se conserva: el reintento recibe el mismo.
    if (e instanceof ErrorNegocio) {
      await d.payments.cancel?.(qr.transactionId).catch(() =>
        registrarAlerta("cobro_por_verificar", { ref: orden.ref, proveedor: d.payments.id, tx: qr.transactionId, motivo: "anulacion_sin_comprobar" }),
      );
    }
    throw e;
  });
  if (!guardado) {
    await guardarCobro(d, orden, {
      provider: d.payments.id,
      transactionId: qr.transactionId,
      amountBob,
      rate: tasa.usdToBob,
      rateDate: tasa.effectiveDate,
    }, sinVerificar);
  }
  return qrParaCliente(d, qr, amountBob, tasa);
}

/**
 * Prepara el pago con tarjeta y devuelve la página de la pasarela. Todo lo que puede fallar sin tocar
 * el cobro vigente se comprueba antes de anularlo.
 */
export async function iniciarTarjeta(d: Dependencias, orden: Order): Promise<{ url: string }> {
  if (!d.tarjeta) throw new ErrorNegocio("No disponible", 404);
  const { proveedor, siteUrl } = d.tarjeta;
  exigirPendiente(orden);
  const tasa = await tasaParaCobrar(d);
  const amountBob = montoACobrar(orden, tasa);
  const email = await d.commerce.getCustomerEmail(orden.ref);
  if (!email) throw new ErrorNegocio("El pedido no tiene un correo, que la pasarela de tarjetas exige. Pague con QR o contáctenos.", 422);
  const anterior = separarReferenciaPago(orden.paymentReference);
  const intentoVigente = anterior?.proveedor === proveedor.id ? anterior.tx : undefined;
  // El intento vigente de la propia pasarela lo revisa ella: se reutiliza o informa que ya se pagó.
  const sinVerificar = intentoVigente ? null : await liberarCobroVigente(d, orden);
  let cobro;
  try {
    cobro = await proveedor.crearCobro({ orderRef: orden.ref, amountBob, email, expiresInMinutes: d.minutosQr, siteUrl, intentoVigente });
  } catch (e) {
    if (!(e instanceof CobroYaPagado)) throw e;
    // Confirma la orden si es el cobro vigente; si no, deja el pago registrado para revisión.
    const r = await procesarEvento(d, { transactionId: e.transactionId, orderRef: orden.ref, status: "paid" }, proveedor);
    throw r?.orden.status === "paid" ? e : new ErrorNegocio(EN_REVISION, 409);
  }
  if (!(await releerPedido(d, orden, `${proveedor.id}:${cobro.transactionId}`))) {
    await guardarCobro(d, orden, {
      provider: proveedor.id,
      medio: proveedor.medio,
      transactionId: cobro.transactionId,
      amountBob,
      rate: tasa.usdToBob,
      rateDate: tasa.effectiveDate,
    }, sinVerificar);
  }
  return { url: cobro.redirectUrl };
}

export const MENSAJE_TOPE_PEDIDOS =
  "En este momento no podemos recibir más pedidos. No se le cobró nada y su carrito sigue guardado. Intente nuevamente más tarde o contáctenos.";
const VENTANA_PENDIENTES_MS = 3_600_000;
const PAUSA_AVISO_TOPE_MS = 10 * 60_000;
/** Pedidos que esta instancia está creando: Odoo quizá aún no los cuenta. */
let creando = 0;

/**
 * Crea el pedido si no se alcanzó el tope global (docs/HOSTING-WALISUMA.md §6.3). Si no se puede contar,
 * no se crea. Es un tope aproximado: puede excederse en una ráfaga contra varias instancias (la reserva
 * en memoria es de cada una) o si Odoo confirma un pedido después de agotarse el plazo. Cerca del tope
 * también puede rechazar de más por segundos: un pedido recién creado se cuenta en Odoo y en la reserva.
 */
async function crearOrdenConTope(d: Dependencias, input: CreateOrderInput): Promise<Order> {
  const maximo = d.maxPedidosPendientes ?? 40;
  const delante = creando++;
  try {
    const pendientes = await d.commerce.contarPendientes(new Date(Date.now() - VENTANA_PENDIENTES_MS), maximo);
    if (pendientes + delante >= maximo) {
      // Un aviso por pausa: uno por rechazo dejaría que un atacante llene el registro.
      if (permitir("checkout:aviso-tope", 1, PAUSA_AVISO_TOPE_MS)) registrarAlerta("tope_pedidos", { motivo: "pendientes_por_hora" });
      throw new ErrorNegocio(MENSAJE_TOPE_PEDIDOS, 503);
    }
    return await d.commerce.createOrder(input);
  } finally {
    creando--;
  }
}

export async function iniciarCheckout(d: Dependencias, entrada: EntradaCheckout) {
  const envio = d.envios.find((e) => e.id === entrada.shippingId);
  if (!envio) throw new ErrorNegocio("Método de envío inválido");
  const quote = cotizar(await d.catalogo(), entrada.items, envio);
  if (quote.issues.length) throw new ErrorNegocio("Hay productos del carrito que requieren atención", 409, quote.issues);
  if (!quote.lines.length) throw new ErrorNegocio("El carrito está vacío");
  // La tasa se valida antes de crear el pedido: con tasa vencida no queda un borrador huérfano en Odoo.
  const tasa = await tasaParaCobrar(d);
  const orden = await crearOrdenConTope(d, { quote, customer: entrada.customer });
  if (Math.abs(orden.currency === "USD" ? orden.total - quote.total : 0) > 0.01) {
    // El total autoritativo es el del origen (Odoo aplica su lista de precios e impuestos).
    console.warn(JSON.stringify({ severity: "WARNING", message: "Diferencia entre cotización web y orden", ref: orden.ref, web: quote.total, origen: orden.total }));
  }
  const qr = await emitirQr(d, orden, tasa);
  return { orden, qr };
}

export interface EstadoOrden {
  orden: Order;
  pago: EventoPago | null;
  /** Hay un pago que no confirmó la orden: el cliente no debe volver a pagar. */
  enRevision?: boolean;
}

/**
 * ¿Lo que consta en la orden impide confirmarla con un pago que el proveedor da por bueno? Devuelve el pago
 * como hay que anotarlo para revisión; `null` si puede confirmarla. Sin la nota del monto se confirma y queda registro: decisión de Andres, 1/1/2027.
 */
async function impedimentoAnotado(d: Dependencias, orden: Order, proveedor: ProveedorPago, pago: EventoPago): Promise<EventoPago | null> {
  const { emitidos, porRevisar } = await d.commerce.cobrosAnotados(orden.ref);
  const cobro = `${proveedor.id}:${pago.transactionId}`;
  // La pasarela de tarjeta informa el valor de la deuda, no lo abonado, y sigue diciendo «pagada» aunque se
  // haya devuelto el dinero: con un pago por revisar decide una persona. Con QR no hace falta, y sería un
  // error: ahí el proveedor solo lo da por bueno cuando una persona ya lo aceptó.
  if (proveedor.medio === "card" && porRevisar.some((p) => p === cobro || p.startsWith(`${cobro}:pago-`))) return pago;
  const montos = emitidos.flatMap((e) => (e.proveedor === proveedor.id && e.tx === pago.transactionId && e.amountBob != null ? [e.amountBob] : []));
  if (!montos.length) registrar("WARNING", "Pago confirmado sin una nota con el monto del cobro", { ref: orden.ref, proveedor: proveedor.id, tx: pago.transactionId });
  const distinto = montos.find((m) => centavos(m) !== centavos(pago.amountBob!));
  return distinto == null ? null : { ...pago, requestedBob: distinto };
}

/** Consulta el cobro vigente de una orden pendiente y aplica el resultado. */
async function revisarCobroVigente(d: Dependencias, orden: Order, proveedor: ProveedorPago, tx: string): Promise<EstadoOrden> {
  const pago = await proveedor.getStatus(tx);
  if (!hayDinero(pago)) return { orden, pago };
  const sinAplicar = async (motivo: MotivoRevision, actual = orden, anotar = pago): Promise<EstadoOrden> => {
    await registrarSinAplicar(d, orden.ref, proveedor, anotar, motivo);
    return { orden: actual, pago, enRevision: true };
  };
  if (!montoCoincide(pago)) return sinAplicar("monto_distinto");
  // Anotarlo otra vez no repite la nota ni la alerta; si solo constan otros pagos de este cobro, este se anota.
  const porRevisar = await impedimentoAnotado(d, orden, proveedor, pago);
  if (porRevisar) return sinAplicar("monto_distinto", orden, porRevisar);
  const confirmada = await d.commerce.markPaid(orden.ref, {
    provider: proveedor.id,
    medio: proveedor.medio,
    transactionId: tx,
    amountBob: pago.amountBob,
    paidAt: pago.paidAt ?? new Date().toISOString(),
  });
  // Se anuló entre la lectura y la confirmación.
  if (confirmada.status === "cancelled") return sinAplicar("orden_anulada", confirmada);
  return { orden: confirmada, pago };
}

/** Consulta el estado y, si el proveedor informa el pago, confirma la orden (idempotente). */
export async function consultarEstado(d: Dependencias, ref: string): Promise<EstadoOrden> {
  const orden = await d.commerce.getOrder(ref);
  if (!orden) throw new ErrorNegocio("Orden no encontrada", 404);
  const r = separarReferenciaPago(orden.paymentReference);
  const proveedor = r && proveedorDe(d, r.proveedor);
  if (!r || !proveedor || orden.status === "paid") return { orden, pago: null };
  if (orden.status === "cancelled") {
    // Un pago tardío no debe perderse, pero la falla del proveedor no impide mostrar la orden anulada.
    const pago = await proveedor.getStatus(r.tx).catch((e: Error) => {
      registrar("WARNING", "No se pudo consultar el cobro de una orden anulada", { ref, proveedor: proveedor.id, error: e.message });
      return null;
    });
    if (pago && hayDinero(pago)) await registrarSinAplicar(d, ref, proveedor, pago, "orden_anulada");
    return { orden, pago: null };
  }
  return revisarCobroVigente(d, orden, proveedor, r.tx);
}

/**
 * Procesa una notificación de pago ya verificada por `proveedor` (sin indicar, el del QR). Nunca confía en ella: vuelve
 * a consultar el cobro. Devuelve `null` si no cambió ni confirmó la orden.
 */
export async function procesarEvento(d: Dependencias, ev: EventoPago, proveedor: ProveedorPago = d.payments): Promise<EstadoOrden | null> {
  if (!hayDinero(ev)) return null;
  const orden = ev.orderRef ? await d.commerce.getOrder(ev.orderRef) : null;
  const r = separarReferenciaPago(orden?.paymentReference ?? null);
  const vigente = r?.proveedor === proveedor.id && r.tx === ev.transactionId;
  if (orden?.status === "pending_payment" && vigente) {
    const estado = await revisarCobroVigente(d, orden, proveedor, ev.transactionId);
    return estado.enRevision ? null : estado;
  }
  const pago = await proveedor.getStatus(ev.transactionId);
  if (hayDinero(pago)) {
    if (!orden) {
      // Sin orden donde anotarlo, esta señal es su único rastro en el sitio.
      registrarAlerta("pago_revisar", { ref: ev.orderRef, proveedor: proveedor.id, tx: ev.transactionId, motivo: "orden_inexistente" });
      return null;
    }
    const motivo = orden.status === "cancelled" ? "orden_anulada" : vigente ? "orden_ya_confirmada" : "no_vigente";
    // Si es el pago que confirmó la orden, ya está registrado y no se repite.
    await registrarSinAplicar(d, orden.ref, proveedor, pago, motivo);
  }
  return orden?.status === "paid" && vigente ? { orden, pago: null } : null;
}

/**
 * Resumen público de una orden: sin datos personales más allá del nombre. `card` solo existe con la
 * tarjeta encendida: disponible, o ya elegida para el cobro vigente.
 */
export function resumenPublico(e: EstadoOrden, tarjeta?: Dependencias["tarjeta"]) {
  const vigente = separarReferenciaPago(e.orden.paymentReference)?.proveedor;
  return {
    ref: e.orden.ref,
    status: e.orden.status,
    createdAt: e.orden.createdAt,
    customerName: e.orden.customer.name,
    lines: e.orden.lines,
    total: e.orden.total,
    currency: e.orden.currency,
    payment: e.pago ? { status: e.enRevision ? ("review" as const) : e.pago.status, paidAt: e.pago.paidAt ?? null } : null,
    ...(tarjeta ? { card: vigente === tarjeta.proveedor.id ? ("current" as const) : ("available" as const) } : {}),
  };
}
