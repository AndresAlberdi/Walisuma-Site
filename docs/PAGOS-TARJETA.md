# Cobro con tarjeta (Libélula)

| Versión | Fecha | Cambio |
|---|---|---|
| 0.1 | 2026-12-29 | Borrador de diseño: generalización del contrato de pago, reglas de negocio y decisiones abiertas. La sección 2 (Libélula) espera el manual oficial |
| 0.2 | 2026-12-29 | Decisiones de Andrés: Walisuma afiliada, cobro en BOB al tipo del BCB, comisión a cargo de Walisuma |
| 0.3 | 2026-12-30 | Datos mínimos del comprador hacia la pasarela (§4.7) y token del pedido fuera de la URL (§4.8), a pedido del Frente 5 |
| 0.4 | 2026-12-30 | Manual oficial v2.145 leído completo: §2 con páginas citadas, §4 ajustado a lo que la API permite, cliente y pruebas (§5), decisiones y preguntas nuevas (§6 y §7), condiciones para conectar según las revisiones de código y de seguridad (§8) |
| 0.5 | 2026-12-30 | Compra con tarjeta construida y **apagada por omisión**: configuración, ruta de cobro, ruta del aviso y página (§5). Estado de cada condición en §8 |
| 0.6 | 2026-12-30 | Conciliación diaria construida, apagada con la tarjeta (§5.2). Preguntas 11 a 14 para Libélula |
| 0.7 | 2027-01-01 | §8: texto del correo «Pago por revisar» escrito, sin aplicar todavía |
| 0.8 | 2027-01-01 | Conciliación: ventana de 30 días y una nota por cada pago (§5.2) |
| 0.9 | 2027-01-01 | §8: el correo «Pago por revisar» ya describe la conciliación de 30 días; falta aplicarlo |
| 0.10 | 2027-01-01 | §5.2 y §8: un pago por revisar impide confirmar el pedido desde la página y el aviso (PR 70) |

> **Estado:** la compra con tarjeta está escrita y probada contra un simulador, y
> **apagada**: sin `CARD_PAYMENT_PROVIDER` el sitio cobra solo con QR. No debe
> encenderse en producción hasta cerrar el §8. Lo que la sección 2 cita sale del
> manual oficial; nada se ha comprobado todavía contra el servicio de Libélula.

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

## 2. Libélula según el manual oficial

Fuente: «Guía de Integración para Empresas», **versión 2.145, abril de 2023**
(39 hojas; se citan los números impresos), entregada por Andrés el 30/12/2026.
SHA-256 `3d0c805c…c6bc337`. El PDF no se sube a este repositorio, que es público.
Es de 2023: hay que confirmar con Libélula que sigue vigente (§7).

### 2.1 Servicios que se usan

| Servicio | Llamada | Uso en el sitio |
|---|---|---|
| Registrar deuda (p. 4–11) | `POST https://api.libelula.bo/rest/deuda/registrar` | Crea el cobro y devuelve `url_pasarela_pagos` e `id_transaccion` |
| Pago exitoso (p. 15–18) | Libélula hace `GET` a `callback_url` y anexa `transaction_id` | Aviso: solo dispara la consulta |
| Consultar deuda por identificador (p. 34–38) | `POST …/rest/deuda/consultar_deudas/por_identificador` | **Fuente de verdad** del estado |
| Consultar pagos (p. 19–22) | `POST …/rest/deuda/consultar_pagos`, por rango de fechas | Conciliación diaria (§5.2) |

No se usan: pagos en caja (p. 14), anulación de pagos en caja (p. 23), regenerar
facturas (p. 24) ni consulta de deudas por fechas (p. 29).

### 2.2 Respuestas a las preguntas de diseño

| Tema | Qué dice el manual | Consecuencia |
|---|---|---|
| Modalidad | Redirección a un enlace de la pasarela (p. 4, 11). No menciona iframe | Página alojada por la pasarela: la tarjeta no toca el DOM de Walisuma |
| Autenticación | Un `appkey` por empresa, dentro del cuerpo (p. 5). Las consultas también admiten GET | Siempre POST: con GET la llave quedaría en la URL y en los registros |
| Registro | Obligatorios: `appkey`, `email_cliente`, el identificador y `lineas_detalle_deuda` (p. 5–6) | §4.7: el correo es el único dato personal exigido siempre |
| Facturación SFE | Con esa modalidad son **requeridos** el documento, su tipo y un código de producto por línea (p. 6). No aclara si `emite_factura: false` exime | Si la cuenta de Walisuma usa SFE, Libélula podría rechazar los registros: pregunta 3 (§7) |
| Vencimiento | `fecha_vencimiento` con formato `yyyy-MM-dd` (p. 5); un ejemplo trae hora (p. 9) | Se asume **por día**: el enlace sigue pagable hasta el fin de ese día (§4.2) |
| Notificación | GET, o «GET/POST» según la página (p. 5, 15). **Sin firma ni token.** No menciona reintentos | El aviso nunca confirma (§4.4) |
| Estado | Por `identificador` del comercio o `codigo_recaudacion`, **no** por `id_transaccion` (p. 34). Trae (p. 35–36) `pagado`, `deuda_expirada`, `valor_total`, `moneda`, `fecha_pago` y `forma_pago` | La orden guarda nuestro identificador, no el de Libélula (§4.3) |
| Medios | Tarjeta (Cybersource de ATC), QR Simple, botón BCP, Tigo Money, BNBNet y Pago Express (p. 3). **Ningún parámetro limita los canales**; `qr_simple_url` solo llega a empresas con ese canal habilitado (p. 11) | Limitar a tarjeta sería una configuración de la cuenta: preguntar a Libélula (§7) |
| Moneda | BOB y USD; recomienda bolivianos (p. 7) | Se envía `moneda: "BOB"` explícita |
| Anulación | Solo de pagos hechos **en caja** (p. 23). Nada para una deuda pendiente | Un enlace emitido no se puede retirar: cambia §4.2 y §4.5 |
| Reembolso | No existe en la API | Solo manual (§4.6) |
| Pruebas | **No hay sandbox aparte**: misma URL de producción con una llave de pruebas (p. 4) | La URL no distingue los ambientes: hay que separar las llaves con cuidado (§4.9) |
| Factura | Puede emitirla Libélula al concluir el pago (`emite_factura`, p. 7) | Factura Walisuma: el cliente envía `false` (decisión 6) |
| Comisión y abono | No los trata | Preguntar a Libélula (§7) |

### 2.3 Contradicciones del manual

Se resolvieron con la opción más segura; se comprueban con la llave de pruebas.

| Punto | Contradicción | Qué hace el cliente |
|---|---|---|
| Nombre del identificador | La tabla dice `identificador_deuda` (p. 5); todos los ejemplos y las consultas, `identificador` (p. 9–13, 34) | Envía `identificador` |
| Tipo de `error` | Booleano en la tabla, `0` en los ejemplos (p. 11) | Acepta ambos; cualquier otra forma es un error |
| Identificador repetido | La respuesta trae `existente`, sin explicación (p. 11) | No depende de ese campo: tras cada registro consulta la deuda y exige que coincidan monto y moneda, y que no esté pagada ni vencida |
| Vigencia del enlace | Hasta que la deuda «sea cancelada» o expire (p. 11): puede significar pagada o anulada, y no hay servicio para anular una deuda pendiente | Supone que solo termina al pagarse o vencer |
| URL de la pasarela | Los ejemplos usan `http://` y otros dominios (p. 11, 32) | Exige `https` y un dominio `libelula.bo` o `todotix.com`; si no, no redirige |
| Zona horaria | No la indica | Asume la hora de Bolivia (UTC−4) |

## 3. Contrato actual y su límite

> Las secciones 3 y 4 conservan el razonamiento del diseño. Lo construido es más simple
> que el §4.1: el QR mantiene su contrato y la tarjeta tiene el suyo
> (`CardPaymentProvider`, en `lib/payments/types.ts`), sin adaptador ni registro genérico.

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
  /** Transacción vigente de la orden con este proveedor: evita una segunda deuda (§4.2). */
  intentoVigente?: string;
  amountBob: number;          // calculado por el servidor
  description: string;
  expiresInMinutes: number;
  siteUrl: string;            // de aquí el proveedor arma el aviso y el retorno, sin el token (§4.8)
  customer?: { email: string }; // Libélula lo exige; el QR no (§4.7)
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
  cancel?(transactionId: string): Promise<void>; // Libélula no lo permite
  /** Libélula avisa por GET, sin cuerpo: la firma propia viaja en la ruta (§4.4). */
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
- **Cambiar de medio** (QR → tarjeta o al revés): antes de crear el intento nuevo se
  consulta el vigente. Si ya está `paid`, se confirma la orden y se rechaza el
  cambio (409). El QR se anula (`cancel`) si su proveedor lo permite.
- **De tarjeta a QR no hay anulación posible** (§2.2): el enlace de Libélula sigue
  pagable hasta el fin del día. El cambio se permite y un pago posterior se trata
  como sobrante (§4.5, decisión 7).
- **Volver a tarjeta** por el mismo monto reutiliza el intento vigente mientras no
  venza: quien llama pasa la transacción registrada en la orden (`intentoVigente`).
  Sin ella, cerca de la medianoche habría dos deudas pagables a la vez.
- **Tasa vencida** (ya en `main`, PR 29): sin tasa vigente no se emite un cobro con tarjeta, igual
  que con el QR.
- **Limpieza de órdenes sin pagar** (D6, `docs/HOSTING-WALISUMA.md` §6.3): con tarjeta
  no puede usar los minutos del QR. Debe esperar el fin del día de vencimiento de
  Libélula **y un margen de horas**, y consultar el cobro antes de cancelar (§8, C2).
- Límite de intentos por orden (como hoy con el QR: 5 cada 10 minutos, además del tope de 5 QR por pedido).

### 4.3 Idempotencia

- El identificador del intento es determinista: `<ambiente>.<ref>.<centavos>.<aaaammdd>`,
  con el día de vencimiento y una letra de ambiente (`l`, `s`, `p`). Reemplaza la
  propuesta `<ref>-<n>`: `n` se perdería al cambiar de medio, porque la orden guarda
  solo la última referencia. Los centavos permiten comprobar el monto pagado.
- **Supuesto por comprobar con la llave de pruebas:** que Libélula no cree una segunda
  deuda con un identificador repetido. El manual solo dice que es «único» en la
  plataforma de la empresa (p. 5). Si las creara, la consulta podría devolver la
  impaga y habría que rediseñar este punto.
- Si cambia la tasa, cambia el monto y nace una deuda nueva; la anterior sigue
  pagable (§4.5).
- Se guarda como `libelula:<identificador>` en `sale.order.reference`. El
  `id_transaccion` de Libélula no sirve para consultar.
- `markPaid` ya es idempotente (`action_confirm` solo desde `draft`/`sent`).
- Notificaciones duplicadas: inofensivas por la regla anterior; se registran.

### 4.4 Notificación y conciliación

- **Aviso** `GET|POST /api/pagos/webhook/libelula/<identificador>/<firma>/`. Libélula
  no firma, así que la `callback_url` lleva una firma HMAC **propia** de cada intento,
  verificada en tiempo constante. Un aviso válido solo dispara `getStatus`; nunca
  confirma, porque la URL queda en registros y la conoce quien la reciba.
  - La firma va en la ruta porque Libélula anexa `transaction_id` a la consulta y no
    documenta cómo la une a una existente (p. 16).
  - `transaction_id`, `invoice_id`, `invoice_url` y cualquier otro dato del aviso se
    ignoran.
  - La ruta actual (`app/api/pagos/webhook/[proveedor]/route.ts`) solo acepta POST y
    un proveedor: hace falta una ruta nueva.
- **Retorno del navegador** `/pago/pedido/<ref>/?retorno=tarjeta` (`url_retorno`):
  muestra «verificando el pago» y sondea `GET /api/pedidos/<ref>/` como hoy. Siempre
  se envía: si falta, Libélula manda al cliente a la `callback_url` (p. 5).
- **Sin aviso ni retorno** (el cliente cierra la ventana tras pagar y el aviso falla),
  la orden queda pendiente. Lo resuelve la conciliación.
- **Conciliación**: el valor de la deuda que informa la pasarela se compara con los
  centavos del identificador; si difiere, el cliente lanza un error, la orden **no**
  se confirma y debe quedar una nota para revisión manual. Además hace falta un
  proceso diario que compare pedidos web con `consultar_pagos`,
  que sí informa `monto_pagado`. La consulta por identificador solo informa el
  valor total de la deuda. No puede depender de una laptop, y debe funcionar **antes**
  de vender (§8, C2).

### 4.5 Pago sobre una orden ya pagada (doble cobro)

Caso: el cliente paga por QR, la orden se confirma, y luego llega un pago
aprobado con tarjeta (o al revés, o un QR anterior pagado tarde).

Los puntos 1 y 4 ya están en la base de pagos (`lib/checkout/servicio.ts`), salvo la
alerta: hoy es la señal `pago_revisar` (`lib/alertas.ts`), que nadie vigila todavía. Reglas:

1. Todo pago `paid` verificado que no confirme la orden (no vigente u orden ya
   pagada) se registra como **pago sobrante** con nota en la `sale.order`
   (proveedor, transacción, monto, fecha) y una alerta. Vale también para una orden
   **cancelada**. El registro es obligatorio: si falla, se reintenta (§8, C2).
2. No se reembolsa automáticamente (decisión de Andrés, §6): el reembolso lo
   inicia una persona con Libélula, porque la API no lo ofrece.
3. Se reduce la ventana del caso: al pasar a tarjeta se anula el QR vigente, y
   la página de tarjeta solo se abre si la orden sigue `pending_payment`. Con
   Libélula la ventana no se cierra: un enlace emitido vive hasta el fin del día.
4. Las notas de Odoo nombran el medio (QR o tarjeta), y cada pago lleva una marca
   `[pago:<proveedor>:<transacción>]` que evita registrarlo dos veces.

### 4.6 Reembolsos

Manual: la API no ofrece reversos (§2.2). Una persona lo gestiona con Libélula y lo
anota en Odoo; el sitio no expone ningún endpoint de reembolso.

### 4.7 Datos del comprador que recibe la pasarela

Se envían la referencia del pedido, el monto y el **correo** del comprador, que es
obligatorio (p. 5). Con facturación SFE podría exigir también el documento (§2.2). El nombre es opcional y no se envía. Tampoco el teléfono, el
documento, la dirección ni el detalle de productos: la deuda lleva una sola línea,
«Pedido <ref>», por el total. Eso evita además diferencias de redondeo.

Libélula no emite la factura (decisión 6). Si eso cambiara, harían falta el documento y la razón
social, y habría que revisar la política de privacidad (Frente 5). El texto actual
del PR 32 ya cubre este diseño: referencia, monto, nombre y correo.

### 4.8 Token de acceso al pedido en la URL

Ya está en `main` (PR 34 y 36): la API lo recibe en la cabecera
`x-pedido-token` y la página en el fragmento (`#t=`), que no llega al servidor.

Queda un punto propio de la tarjeta:

- **`url_retorno` nunca lleva el token.**
- Al volver de Libélula la página se abre sin fragmento, y el PR 34 no guarda el token
  en otro lugar. Antes de redirigir hay que guardarlo en `sessionStorage` y leerlo al
  volver. Si el cliente regresa en otro navegador, no podrá ver el pedido y la página
  debe explicarle qué hacer.

### 4.9 Llaves y ambientes

- Llave de pruebas y llave real comparten URL (p. 4): una llave real en staging
  cobraría dinero de verdad, y una de pruebas en producción confirmaría pedidos sin
  cobrar.
- Cada ambiente tiene su propio secreto en el Secret Manager de su proyecto. Nombres
  usados: `LIBELULA_APPKEY` y `LIBELULA_AVISO_SECRETO` (propio del sitio).
- Antes de abrir ventas, una compra real de monto mínimo, comprobada en la cuenta de
  Walisuma, confirma que la llave es la correcta.

## 5. Código

- `lib/payments/libelula.ts`: cliente HTTP que recibe las credenciales por
  constructor, con tiempo de espera, validación zod, firma propia del aviso y lista de
  dominios admitidos para redirigir. Ante cualquier respuesta dudosa lanza un error;
  nunca la interpreta como pagada ni como impaga. Un pago en otra moneda o por otro
  monto se informa con `inReview`: no confirma la orden y queda registrado con alerta.
- `tests/libelula-falso.ts` y `tests/libelula.test.ts`: Libélula simulado en memoria;
  nunca se apunta al servicio real.
- `iniciarTarjeta` (`lib/checkout/servicio.ts`): exige tasa vigente y correo, consulta y
  anula el QR, crea o reutiliza el cobro y guarda el intento en la orden.
- `POST /api/pedidos/<ref>/tarjeta/`: devuelve la dirección de la pasarela.
- `GET|POST /api/pagos/webhook/libelula/<intento>/<firma>/`: el aviso. Si la consulta
  falla o el pago todavía no consta, responde 503 para que pueda reintentarse.
- `components/carrito/EstadoPedido.tsx`: elegir el medio, ir a la pasarela y «verificando
  su pago» al volver.

### 5.1 Encender y apagar

Encender exige las cinco variables. Con una mal puesta **las API del sitio responden 500,
también el QR**, aunque `/health/` siga en 200: la configuración se valida al atender, no al
desplegar. Antes de dar tráfico a una revisión, exija 200 en `GET /api/anti-bot/`. Para
apagar, deje `CARD_PAYMENT_PROVIDER` vacía; otro valor es un error.

| Variable | Valor |
|---|---|
| `CARD_PAYMENT_PROVIDER` | `libelula` |
| `LIBELULA_APPKEY` | **Secreto.** Llave del ambiente |
| `LIBELULA_APPKEY_SHA256` | Huella SHA-256 de esa llave, en hexadecimal |
| `LIBELULA_MODO` | `real` en producción, `pruebas` en los demás |
| `LIBELULA_AVISO_SECRETO` | **Secreto** propio, de 32 caracteres o más, distinto de `PAYMENT_WEBHOOK_SECRET` |

El modo lo declara una persona: que la llave sea de verdad la real solo lo prueba la
compra mínima del §4.9.

**Al apagar** con cobros en curso, el sitio deja de seguirlos: su aviso recibe 404 y esos
pedidos no pueden pasar a QR (señal `cobro_por_verificar`), y la conciliación tampoco corre. Antes de apagar, espere el fin del día
de vencimiento o revise en el panel de Libélula los pagos de esos pedidos.

**Antes de volver a
encender**, anule en Odoo toda orden cuyo pago se haya devuelto: la conciliación mira 30 días atrás y podría
confirmarla.

### 5.2 Conciliación diaria

Parte de la tarea diaria (`docs/PAGOS-QR.md` §1.2). Solo corre con la tarjeta encendida, entre el
control de pagos por revisar y la limpieza de pedidos. Código: `lib/tareas/conciliacion.ts`.

1. Pide a `consultar_pagos` los últimos 30 días. Repetir la ventana cubre demoras, cortes y el pago que Odoo
   no deja aplicar.
2. El identificador de cada pago dice de qué orden es, aunque Odoo haya perdido el intento.
3. Dos lecturas en Odoo descartan los pagos ya anotados en su propia orden. Los demás se revisan
   uno por uno: si la orden está pendiente y hay un solo pago exacto, se consulta el cobro y se confirma; si
   no, quedan anotados con la alerta `pago_revisar`.
4. Compara lo **abonado** con lo solicitado: es lo único que lo informa.
5. Si un cobro tiene otro monto o más de un pago, no confirma la orden: deja **una nota por cada pago, con su
   monto**, y una alerta. El pago que confirmó la orden no se anota. Un pago ya anotado no confirma la orden
   aunque después quede solo en la lista.

| Qué pasa | Qué hace la tarea |
|---|---|
| Libélula u Odoo no responden, una nota no se guarda, la lista viene incompleta o falta tiempo | Falla y avisa al vigilante. Cloud Scheduler reintenta y la limpieza no corre |
| Pago sin orden, o con un identificador que no es del sitio | Alerta `pago_revisar` con motivo `orden_inexistente` y termina bien: reintentar no lo arregla. El vigilante recibe la falla los días en que se avisa |

Un pago sin orden no se puede anotar, así que su alerta se repite: en cada corrida mientras tenga menos de
tres días y después solo los martes, hasta que sale de la ventana. Son 3 correos de «Pago por revisar» en los
primeros días y hasta 4 recordatorios. Si la tarea además falla por otra causa, los reintentos repiten la
señal, y el límite de un correo cada 5 minutos agrupa las seguidas. El vigilante recibe la falla
esos mismos días. Sin fecha legible se trata siempre como reciente. Si el identificador es ajeno, la
alerta lleva el `id_transaccion` de Libélula, porque el otro podría ser un dato personal.

**Un pago que Odoo nunca deja aplicar** da un `sin_registrar` diario y la falla en el vigilante hasta que se
resuelva, por 30 días como máximo. Mientras tanto la limpieza de pedidos no corre. Se resuelve confirmando o
anulando la orden en Odoo: la corrida siguiente anota el pago.

**Tiempo.** El control y la conciliación comparten 30 s; el peor caso de la tarea sigue en 51 de los
60 s de Cloud Run. Capacidad, **supuesta y sin medir** en el Odoo real: a 0,4 s por llamada y tres
pagos a la vez, unos 15 a 20 pagos que revisar uno por uno en cada corrida. Los ya anotados no cuentan.
Si no alcanza, la corrida falla y el reintento sigue con los que faltan.

**Qué se supone de Libélula** (falta confirmarlo, §7):

| Supuesto | Si no se cumple |
|---|---|
| Sin pagos en el rango responde `error: 0` y una lista vacía | La tarea falla todos los días sin ventas |
| Las fechas van en una zona cercana a la de Bolivia. Se piden días enteros y uno más al final | Con más de 6 h de diferencia faltarían los pagos más antiguos de la ventana, ya vistos el día anterior |
| La lista llega entera. Si el mensaje anuncia otra cantidad, la tarea falla | Un recorte sin anuncio pasaría inadvertido |
| Acepta un rango de 30 días | La tarea falla todos los días |
| Un pago aparece dentro de los 30 días | Uno que aparezca más tarde con su fecha original no se vería. Si aparece después de tres días y no tiene orden, se avisa el martes |
| `moneda` puede faltar, como en el ejemplo. La moneda se comprueba con la consulta del cobro antes de confirmar una orden | La nota de un pago que no confirma diría «Bs» aunque fuera otra moneda |
| Si `moneda` viene, es «BOB» | Con «Bs», ningún pago pendiente se confirmaría: quedarían por revisar |
| Dos filas iguales en todo son el mismo pago | Dos pagos idénticos hasta en la hora y el número se contarían como uno. Se registra cuántas filas se descartan |
| La fecha, el número, el monto y la moneda de un pago no cambian entre una lista y otra | El mismo pago se anotaría dos veces |
| Acepta una fecha final futura | La tarea falla todos los días |
| La cuenta de Libélula es solo del sitio | Cada cobro ajeno daría una alerta diaria |

**Límites.** La página y el aviso solo ven el valor de la deuda, no lo abonado. Si el pedido ya tiene anotado un
pago de ese cobro por revisar, no lo confirman (§8, condición 7); si todavía no está anotado, sí podrían. Por eso,
**al devolver el dinero hay que anular la orden**, antes de devolverlo. Por la misma razón, la página puede anotar el valor de la deuda y la conciliación, lo abonado: si un cobro tiene una nota
por lo solicitado y otra por un monto distinto, compruebe en el panel de Libélula cuántos pagos hubo antes de
devolver. Otros casos:

- Dos abonos que juntos suman lo solicitado quedan por revisar.
- Con dos pagos exactos y la orden pendiente, las dos notas dicen «el monto pagado no es el solicitado»: lo que
  no coincide es el total.
- Si el aviso confirma la orden justo mientras se anotan sus dos pagos, queda también una nota por el que la
  confirmó: solo sobra uno.
- Si el primer pago ya no está en la lista, un segundo por el mismo monto se toma por el primero y no se avisa.
  Haría falta que llegara 30 días después o que Libélula quitara el primero.

Con la tarjeta apagada no concilia: vea «Al apagar» en §5.1. Si una persona confirma a mano
en Odoo una orden cuyo pago nadie anotó, sale un `pago_revisar` con motivo `orden_ya_confirmada`.

## 6. Decisiones

Tomadas por Andrés el 29/12/2026:

| # | Decisión | Resultado |
|---|---|---|
| 1 | ¿Walisuma ya está afiliada a Libélula? | **Sí.** Se puede pedir la llave de pruebas |
| 2 | Moneda del cobro con tarjeta | **BOB al tipo oficial del BCB**, calculado en el servidor como el QR |
| 3 | ¿Quién asume la comisión? | **Walisuma.** El cliente paga el precio publicado, sin recargo |

Tomadas por Andrés el 30/12/2026, con el manual ya leído:

| # | Decisión | Resultado |
|---|---|---|
| 4 | ¿Libélula también para el QR? | **Solo tarjeta.** El QR es el del BISA. La API no permite limitarlo por cobro: hay que pedir a Libélula que habilite solo ese canal en la cuenta (§7, pregunta 2) |
| 5 | Reembolso de un pago sobrante | **Manual**: la API no ofrece reembolsos |
| 6 | ¿Quién emite la factura de una venta con tarjeta? | **Walisuma**, con su propio sistema, como en el QR. El cliente envía `emite_factura: false` |
| 7 | Cambio de tarjeta a QR con el enlace aún pagable | **Se permite.** Un segundo pago se registra con alerta y se devuelve a mano (§4.5) |

No quedan decisiones abiertas de diseño. Si Libélula no pudiera limitar la cuenta a
tarjeta, la decisión 4 vuelve a Andrés.

## 7. Preguntas para Libélula

1. ¿La guía v2.145 (abril de 2023) sigue vigente? ¿Hay una más nueva?
2. ¿Se puede habilitar **solo tarjeta** en la cuenta de Walisuma?
3. ¿La cuenta de Walisuma usa facturación SFE? ¿`emite_factura: false` exime del
   documento y de los códigos de producto?
4. Llave de pruebas y tarjetas de prueba: ¿alguna respuesta distingue la llave de
   pruebas de la real?
5. ¿Se puede anular una deuda pendiente? ¿`fecha_vencimiento` admite hora?
6. ¿Qué responde un `identificador` repetido? ¿Qué significa `existente`? ¿Qué
   caracteres y longitud admite?
7. El aviso: ¿GET o POST?, ¿reintenta si falla?, ¿desde qué IP llega?, ¿puede ir
   firmado?
8. ¿Qué dominio y protocolo usa hoy `url_pasarela_pagos`?
9. ¿Las tarjetas emitidas en el exterior pagan en BOB sin una habilitación aparte?
10. Comisión por medio, plazo de abono y procedimiento de reembolso y contracargo.
11. `consultar_pagos`: ¿qué responde cuando no hay pagos? ¿Tiene un tope de resultados, páginas o un rango máximo de fechas?
12. ¿En qué zona horaria van `fecha_inicial`, `fecha_final` y `fecha_pago`? ¿`fecha_pago` trae siempre la hora? ¿Se filtra por la fecha de pago?
13. ¿Cuánto puede tardar un pago en aparecer en esa lista? ¿Trae `moneda`?
14. ¿Un mismo identificador puede tener dos pagos? ¿Cada uno con su `id_transaccion`?
15. ¿Un abono menor que la deuda la marca como pagada?
16. Después de una devolución, ¿qué muestran `consultar_pagos` y la consulta de la deuda?

Para Walisuma: ¿la cuenta de Libélula se usa también para cobros ajenos al sitio?

## 8. Condiciones para conectar el cliente al flujo de compra

Salen de las revisiones de código y de seguridad del 30/12/2026. El cliente puede
fusionarse apagado; **no se enciende** en producción hasta cerrar esta lista.

| # | Estado al 30/12/2026 |
|---|---|
| C1 | Hecha la comprobación de modo y huella. Falta la compra real mínima |
| C2 | Hecho el registro con alerta de pagos sobrantes, tardíos o por otro monto. Conciliación diaria construida (§5.2), sin probar contra Libélula. Falta que corra en producción y confirmar los supuestos. Guardar todos los intentos: reemplazado por la conciliación, que parte de los pagos de Libélula. La revisión de seguridad lo **aceptó con condiciones** (abajo) |
| C3 | Hecha con el simulador. Faltan método, reintentos e IP reales |
| C4 | Hecha: estado reutilizado 5 s, consultas unidas, pausa de 30 s tras tres fallas del servicio (por operación; un aviso auténtico la omite) y plazo total de 25 s. Vale por instancia |
| C5 | **Abierta.** Antes de entregar el enlace se relee el pedido, lo que reduce la ventana de un doble cobro; no la cierra. Pedir QR y tarjeta a la vez puede emitir ambos: el pago sobrante queda registrado con alerta. Sin candado entre instancias: depende de cómo trate Libélula un identificador repetido (pregunta 6). Ya no falla si dos solicitudes confirman la misma orden |
| C6 | Hecha |
| C7 | Hecha sobre el código apagado; se repite con la llave, antes de encender |
| C8 | Hecha. Falta confirmar el dominio real |

La búsqueda del cliente en Odoo por correo, que podía asociar el pedido a otra persona, ya no usa
comodines (PR 52).

**Condiciones de la revisión de seguridad sobre la conciliación (30/12/2026), antes de encender:**

1. Respuesta escrita de Libélula a las preguntas 11 a 16, comprobada con la llave de pruebas. Si alguna no se
   confirma, agregar el control inverso: consultar los cobros de las notas «Cobro con tarjeta emitido» de
   órdenes sin pago.
2. Hecha en código: la ventana es de 30 días (§5.2). Falta confirmar que Libélula la acepte (pregunta 11). Tras un
   corte de más de tres días se revisa a mano el panel de Libélula: un pago sin orden se avisaría recién el martes.
3. Que el correo de «Pago por revisar» diga que puede haber más pagos y dónde verlos: con varios sin orden
   llega uno solo, y la alerta es su único rastro en el sitio. **Escrito** (`infra/gcp/alertas-gcp.sh` 1.3, al día con §5.2);
   falta volver a aplicar las alertas en cada ambiente.
4. Alertas, vigilante y tarea programada creados en producción, y un `orden_inexistente` probado de punta a punta.
5. La limpieza sigue saltando los pedidos que tuvieron tarjeta. Si eso cambia, se revisa de nuevo.
6. La cuenta de Libélula es solo del sitio.
7. Agregada el 01/01/2027: que la página y el aviso no confirmen un pedido con pagos de ese cobro por revisar.
   **Cumplida en código y con pruebas** (PR 70, `impedimentoAnotado` en `lib/checkout/servicio.ts`). Falta comprobarla
   con Libélula real.

**Falsa alarma conocida:** si Odoo confirma la orden pero se corta la respuesta, la orden queda pagada
sin su nota, y después sale un `pago_revisar` con motivo `orden_ya_confirmada`. Quien lo revise debe comprobar
si hubo un solo pago; en ese caso no hay nada que devolver. Pasa también con el QR.

Casos en que pedir tarjeta otra vez responde 503 y el mensaje dirige al QR: Libélula no marca
vencida una deuda de un día anterior (`VENCIMIENTO_DUDOSO`), o la marca vencida antes de
terminar su día (`DEUDA_DISTINTA`). Tras rotar la llave, un pedido con un cobro de la llave
anterior no admite tarjeta ni QR (`CONSULTA_RECHAZADA`): requiere revisión manual.

Detalle de cada condición:

| # | Severidad | Condición |
|---|---|---|
| C1 | HIGH | Impedir que producción use una llave de pruebas (entregaría pedidos sin cobrar) y que otro ambiente use la real. Declarar por ambiente el modo de la llave y su huella SHA-256, y no atender si no coinciden. Repetir la compra real mínima en cada rotación. Tras rotar, una orden con un intento de la llave anterior no podrá pagar con tarjeta: ofrecer QR o revisión manual |
| C2 | HIGH | Ningún pago real sin registro: encontrar los de cualquier intento de la orden y no solo del último (la condición original pedía guardar la lista de intentos; la reemplaza la conciliación, con las condiciones de arriba); registrar con alerta el pago sobrante, también en órdenes canceladas, con escritura **obligatoria** y no de mejor esfuerzo; que `LibelulaClient.getStatus` informe `inReview` con ambos montos en vez de lanzar `MONTO_DISTINTO` o `MONEDA_DISTINTA`, para que la base de pagos lo registre; dejar horas de margen antes de cancelar, porque algunos canales confirman «algunas horas después» (p. 18); y tener la conciliación diaria funcionando |
| C3 | MEDIUM | Ruta del aviso: verificar la firma antes de cualquier llamada externa, limitar por IP y por intento, confirmar solo con `getStatus`, responder 5xx si la consulta falla y probar el identificador con «/» en la referencia |
| C4 | MEDIUM | Sondeo: reutilizar unos segundos el estado de cada intento, unir consultas simultáneas, limitar por pedido y cortar las llamadas si Libélula falla. Fijar un plazo total: crear un cobro hace hasta tres llamadas de 15 s |
| C5 | MEDIUM | Concurrencia: exclusión por orden que sirva entre instancias, para no registrar dos cobros ni confirmar dos veces. Probar con la llave de pruebas dos registros simultáneos |
| C6 | MEDIUM | Si al crear un cobro la orden resulta pagada (`YA_PAGADA`), confirmarla con `consultarEstado` y no reemplazar su referencia |
| C7 | MEDIUM | Repetir la revisión de seguridad sobre el código ya conectado |
| C8 | LOW | Redirigir con `location.assign` a la URL validada por el servidor: la CSP bloquea formularios hacia otros dominios y no debe ampliarse |

Además, con la llave de pruebas: comprobar el supuesto del §4.3, las contradicciones
del §2.3, el vencimiento por día y cuándo pasa `deuda_expirada` a verdadero. El control de `https` y de dominios no se relaja si
Libélula responde con `http`: se consulta con ellos.
