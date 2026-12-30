# Cobro con tarjeta (Libélula)

| Versión | Fecha | Cambio |
|---|---|---|
| 0.1 | 2026-12-29 | Borrador de diseño: generalización del contrato de pago, reglas de negocio y decisiones abiertas. La sección 2 (Libélula) espera el manual oficial |
| 0.2 | 2026-12-29 | Decisiones de Andrés: Walisuma afiliada, cobro en BOB al tipo del BCB, comisión a cargo de Walisuma |
| 0.3 | 2026-12-30 | Datos mínimos del comprador hacia la pasarela (§4.7) y token del pedido fuera de la URL (§4.8), a pedido del Frente 5 |

> **Estado:** diseño propuesto, sin implementar en el flujo de compra. Ningún dato
> de Libélula de este documento está verificado hasta que la sección 2 cite el
> manual oficial. No se conecta con un ambiente real sin credenciales de sandbox.

## 1. Objetivo y principios

walisuma.bo debe aceptar tarjetas de débito y crédito, nacionales e
internacionales, además del QR. Tres principios no se negocian:

1. **Ningún dato de tarjeta pasa por el servidor de Walisuma (PCI DSS).** El
   cliente escribe la tarjeta solo en la página de la pasarela (redirección) o en
   un campo alojado por ella (iframe). El sitio recibe un identificador de
   transacción y un estado, nunca el número (PAN), el CVV ni la fecha. Así el
   comercio queda en el alcance mínimo del cuestionario de autoevaluación
   (SAQ A), y no en SAQ A-EP o D.
2. **El precio lo decide el servidor.** El monto en BOB se calcula en centavos
   enteros con la tasa vigente (`lib/currency.ts`) y se envía a la pasarela
   desde el servidor; la URL de retorno del navegador **nunca** confirma un pago.
3. **Solo la notificación verificada o la consulta de estado confirman.** El
   retorno del navegador sirve para mostrar «verificando» y disparar una
   consulta servidor a servidor.

## 2. Libélula ⚠️ pendiente del manual oficial

Fuentes revisadas al 29/12/2026:

- Sitio público `libelula.bo`: suite multicanal con **Visa/Mastercard**, QR
  Simple, Google Pay, Tigo Money, BNB, PIX y débito; «Integración REST-API»;
  plug-ins para comercio electrónico; facturación electrónica integrada.
  No publica la API en HTML: los documentos se descargan del menú
  «Documentación API».
- Copia de terceros de la «Guía de integración para empresas v2.7.1» (2020):
  sugiere un servicio de **registro de deuda** que devuelve una URL de la
  pasarela de pagos y avisa por una URL de retorno (*callback*). **No se usa
  como fuente**: es antigua y no oficial.

Preguntas a responder con el manual (cada una cambia el diseño):

| Tema | Pregunta | Impacto |
|---|---|---|
| Modalidad | ¿Página alojada (redirección), iframe o ambas? | PCI: ambas son SAQ A si la tarjeta no toca el DOM de Walisuma |
| Registro | Método, campos obligatorios, identificador propio del comercio, vencimiento | `crearCobro` y la idempotencia (§4.3) |
| Notificación | ¿Cómo autentica el callback (firma, token, IP)? ¿Reintenta? ¿Es GET o POST? | Si no hay firma, el callback solo **dispara** una consulta de estado (§4.4) |
| Estado | ¿Hay consulta de estado por identificador? Estados posibles | Sondeo y conciliación |
| Medios | ¿Se puede limitar la página a tarjeta? ¿O siempre ofrece todos los canales? | Solapamiento con el Frente 2 (QR BISA), §6 |
| Moneda | ¿Acepta el monto en BOB para tarjetas internacionales? | Se cobra en BOB (§6); confirmar que no exige USD |
| Anulación | ¿Se puede anular un cobro pendiente? | Cambio de medio de pago (§4.2) |
| Reembolso | ¿API de reverso o solo desde el panel? Plazos | §4.6 |
| Sandbox | URL, credenciales, tarjetas de prueba | Pruebas en staging |
| Comercial | Comisión por medio y plazo de abono (Walisuma ya está afiliada) | Costo para Walisuma, §6 |

## 3. Contrato actual y su límite

`QrPaymentProvider` (`lib/payments/types.ts`) supone que el cobro **es** una
imagen QR: `createQr` devuelve `qrPayload`. Además el flujo usa **un solo**
proveedor (`d.payments`), elegido por `PAYMENT_PROVIDER`, y compara el
proveedor de la orden con ese único `id`. Con QR y tarjeta a la vez, una orden
cuya referencia vigente sea de Libélula quedaría ignorada por `consultarEstado`
mientras `d.payments` sea el del QR.

Lo que sí sirve y se conserva: la referencia `proveedor:transacción` en
`sale.order.reference`, la regla de **una sola transacción vigente**, la
confirmación idempotente (`markPaid`) y la verificación del webhook en el
proveedor.

## 4. Diseño propuesto

### 4.1 Contrato generalizado (añadido, no reemplazo)

Se añade una interfaz de cobro con una **instrucción** discriminada; el contrato
QR actual queda intacto y se adapta, de modo que el Frente 2 no tenga que
cambiar su proveedor:

```ts
export type MedioPago = "qr" | "card";

export type Instruccion =
  | { kind: "qr"; qrPayload: string; qrImage?: string }
  | { kind: "redirect"; url: string }; // página alojada de la pasarela

export interface SolicitudCobro {
  orderRef: string;
  /** Identificador idempotente del intento: `${orderRef}-${n}`. */
  attemptId: string;
  amountBob: number;          // calculado por el servidor
  description: string;
  expiresInMinutes: number;
  returnUrl: string;          // solo muestra «verificando»; no confirma ni lleva el token (§4.8)
  customer?: { name: string; email: string }; // solo si la pasarela lo exige (§4.7)
}

export interface CobroEmitido {
  transactionId: string;
  instruccion: Instruccion;
  expiresAt: string;
}

export interface PaymentProvider {
  readonly id: string;
  readonly medios: readonly MedioPago[];
  crearCobro(s: SolicitudCobro): Promise<CobroEmitido>;
  getStatus(transactionId: string): Promise<EventoPago>;
  cancel?(transactionId: string): Promise<void>;
  refund?(transactionId: string, amountBob: number): Promise<{ refundId: string }>;
  parseWebhook(rawBody: string, headers: Headers, url: URL): Promise<EventoNotificado>;
}

/** La notificación puede traer el estado firmado o solo un aviso a verificar. */
export type EventoNotificado =
  | { tipo: "verificado"; evento: EventoPago }
  | { tipo: "aviso"; transactionId: string };
```

- `adaptarQr(p: QrPaymentProvider): PaymentProvider` envuelve el contrato QR
  actual (`createQr` → `instruccion.kind = "qr"`), sin tocar `mock.ts` ni el
  proveedor del BISA.
- `lib/payments/index.ts` pasa de una instancia a un **registro por id**
  (`getPaymentProvider(id)`, `getPaymentProviders()`), y `Dependencias.payments`
  pasa a ser ese registro. `consultarEstado` y `procesarEvento` consultan el
  proveedor **nombrado en la referencia de la orden**, no uno fijo.
- `lib/config.ts`: `PAYMENT_PROVIDER` se mantiene para el QR (compatibilidad) y
  se añade `CARD_PAYMENT_PROVIDER` (`libelula` | vacío), más las variables de
  Libélula, con las credenciales solo desde Secret Manager.

Estos tres archivos son compartidos con el Frente 2: el cambio es **solo
aditivo** y se coordina con la sesión Principal antes de editarlos.

### 4.2 Un medio de pago por orden y cambio de medio

- La orden tiene a lo sumo **un intento vigente** (`reference =
  proveedor:transacción`). El cliente elige QR o tarjeta en el paso de pago; la
  elección crea el intento.
- **Cambiar de medio** (QR → tarjeta o al revés) reutiliza la regla actual de
  regenerar QR: antes de crear el intento nuevo se consulta el vigente; si ya
  está `paid`, se confirma la orden y se rechaza el cambio (409); si no, se
  anula (`cancel`) cuando el proveedor lo permite y se crea el nuevo.
- Límite de intentos por orden (como hoy con el QR: 5 cada 10 minutos).

### 4.3 Idempotencia

- `attemptId = <ref>-<n>` se envía a la pasarela como identificador propio del
  comercio; si la red falla después de registrar, el reintento con el mismo
  `attemptId` debe devolver la misma transacción (si Libélula rechaza
  duplicados, se recupera por consulta).
- `markPaid` ya es idempotente (`action_confirm` solo desde `draft`/`sent`).
- Notificaciones duplicadas: inofensivas por la regla anterior; se registran.

### 4.4 Notificación y conciliación

- **Webhook** `POST|GET /api/pagos/webhook/libelula/`: si Libélula firma el
  aviso, se verifica en tiempo constante (`timingSafeEqual`) y se procesa; si no
  lo firma, el aviso se trata como `tipo: "aviso"` y **solo dispara**
  `getStatus` servidor a servidor con la credencial del comercio. Nunca se
  confía en el estado que trae una URL sin firma.
- **Retorno del navegador** `/pedido/<ref>/?retorno=tarjeta`: muestra
  «verificando el pago» y sondea `GET /api/pedidos/<ref>/` como hoy.
- **Conciliación**: el monto cobrado que informa la pasarela se compara con el
  `amountBob` registrado en la orden; si difiere, la orden **no** se confirma y
  queda una nota para revisión manual. Se propone un reporte diario
  (comando, no cron en esta fase) que compare pedidos web con el reporte de
  Libélula.

### 4.5 Pago sobre una orden ya pagada (doble cobro)

Caso: el cliente paga por QR, la orden se confirma, y luego llega un pago
aprobado con tarjeta (o al revés, o un QR anterior pagado tarde).

Hoy `procesarEvento` **ignora** el evento de una transacción que no es la
vigente: el dinero quedaría cobrado sin rastro en Odoo. Se propone:

1. Todo pago `paid` verificado que no confirme la orden (no vigente u orden ya
   pagada) se registra como **pago sobrante** con nota en la `sale.order`
   (proveedor, transacción, monto, fecha) y un log `WARNING`.
2. No se reembolsa automáticamente (decisión de Andrés, §6): el reembolso lo
   inicia una persona desde el panel de la pasarela o con `refund` si existe.
3. Se reduce la ventana del caso: al pasar a tarjeta se anula el QR vigente, y
   la página de tarjeta solo se abre si la orden sigue `pending_payment`.

### 4.6 Reembolsos

- Fase 1 (propuesta): manual. Una persona reembolsa en el panel de Libélula y
  lo anota en Odoo; el sitio no expone ningún endpoint de reembolso.
- Fase 2 (si la API lo permite): `refund` invocado desde Odoo o desde un
  comando administrativo autenticado, nunca desde el navegador del cliente.

### 4.7 Datos del comprador que recibe la pasarela

Mínimo necesario. Se envían el monto, la referencia del pedido y, solo si el
manual los exige, el nombre y el correo del comprador (la guía de 2020 pedía el
correo). Nunca el teléfono, el documento ni la dirección, salvo que el manual
los haga obligatorios. La política de privacidad (Frente 5) debe decir qué
datos recibe Libélula; se confirma con el manual.

### 4.8 Token de acceso al pedido en la URL

Hoy la página y la API del pedido llevan el token en la consulta (`?t=`). La
página ya usa `referrer: "no-referrer"`, así que el token no se filtra a
Libélula al redirigir. Pero los registros de solicitudes del alojamiento guardan
la URL completa, y con ella el token. Propuesta, a coordinar porque toca
archivos del flujo de compra:

- **API:** el token viaja en una cabecera (`x-order-token`) y no en la URL.
- **Página:** el token pasa al fragmento (`#t=`), que el navegador no envía al
  servidor.
- **`returnUrl` hacia Libélula:** nunca lleva el token. Al volver, el navegador
  lo recupera de `sessionStorage`.
- Durante la transición se acepta `?t=` para los enlaces ya enviados.

## 5. Esqueleto en esta rama

- `lib/payments/libelula.ts`: cliente HTTP sin credenciales embebidas
  (las recibe por constructor), con tiempo de espera, validación zod de las
  respuestas y verificación de notificaciones en tiempo constante.
- `tests/libelula-falso.ts` y `tests/libelula.test.ts`: Libélula simulado en
  memoria; nunca se apunta a un servicio real.
- No se registra todavía en `lib/payments/index.ts` ni en `lib/config.ts` y no
  cambia el flujo de compra: eso espera el manual y la coordinación con el
  Frente 2.

## 6. Decisiones

Tomadas por Andrés el 29/12/2026:

| # | Decisión | Resultado |
|---|---|---|
| 1 | ¿Walisuma ya está afiliada a Libélula? | **Sí.** Se pueden pedir credenciales de sandbox |
| 2 | Moneda del cobro con tarjeta | **BOB al tipo oficial del BCB**, calculado en el servidor como el QR |
| 3 | ¿Quién asume la comisión? | **Walisuma.** El cliente paga el precio publicado, sin recargo |

Abiertas:

| # | Decisión | Opciones | Recomendación |
|---|---|---|---|
| 4 | ¿Libélula también para el QR? | Solo tarjeta / tarjeta y QR | A decidir con el Frente 2 (BISA): si la página de Libélula siempre ofrece QR, el cliente vería dos QR distintos |
| 5 | Reembolso de un pago sobrante | Manual / automático | **Manual** en la fase 1 |
