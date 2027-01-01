# Cobro con QR

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: contrato del proveedor, proveedor simulado y criterios para integrar uno real |
| 1.1 | 2026-12-29 | Proveedor real elegido: QR del Banco BISA a través de ManejoQRSimple (`PAYMENT_PROVIDER=manejoqr`, §4); preguntas al banco (§5) |
| 1.2 | 2026-12-30 | §1.1: las alertas ya existen en staging; faltan en producción |
| 1.3 | 2027-01-01 | §1.2: la tarea diaria y el vigilante ya están activos en staging; faltan en producción |
| 1.4 | 2027-01-01 | §1 y §4: se entrega el mismo QR mientras siga vigente (PR 60); §1.1: señal `tope_pedidos` (PR 62) |
| 1.5 | 2027-01-01 | §1, §1.1 y §4.4: tope de 5 QR por pedido, comparación con el monto registrado y relectura antes de guardar (PR 70) |

El sitio cobra en **bolivianos** con un **QR interoperable** que el cliente paga desde la aplicación de su banco. El banco de Walisuma es el **Banco BISA**, y el sitio llega a él a través de **ManejoQRSimple** (§4; decisión de Andres del 29/12/2026). El código depende de una interfaz: hay un proveedor simulado para desarrollo y staging y el adaptador de ManejoQRSimple.

## 1. Contrato

`lib/payments/types.ts`:

| Método | Responsabilidad |
|---|---|
| `createQr({ orderRef, amountBob, description, expiresInMinutes })` | Emite el QR y devuelve `transactionId`, el contenido a codificar (`qrPayload`) o la imagen (`qrImage`) y el vencimiento |
| `getStatus(transactionId)` | Consulta el estado: `pending`, `paid`, `expired` o `failed` |
| `cancel?(transactionId)` | Anula un QR pendiente antes de emitir otro (si el proveedor lo permite) |
| `recuperarQr?(transactionId, amountBob)` | Devuelve el QR ya emitido si todavía se puede pagar por ese monto; si no, `null`. No emite ni anula nada |
| `parseWebhook(rawBody, headers)` | **Verifica la autenticidad** de la notificación y la interpreta; debe lanzar error si la firma no es válida |

El caso de uso (`lib/checkout/servicio.ts`) ya resuelve lo que es común a cualquier proveedor:

- Monto en BOB calculado en centavos enteros con la tasa vigente; la tasa queda anotada en el pedido.
- Un solo QR vigente por pedido y **5 por pedido como máximo**, contando el primero (`MAX_QR_POR_PEDIDO`). Se cuentan en las notas del pedido (un QR anterior cuya nota no se guardó puede no contarse), así que el tope sobrevive a reinicios y vale para todas las instancias; si Odoo no deja contarlos, no se emite. Agotados, el último se conserva mientras se pueda pagar y la respuesta es un 429 que ofrece la tarjeta, si está encendida, o el contacto.
- Volver a entregar el QR vigente no suma. Pedirlo otra vez entrega **el mismo** si sigue activo, le quedan al menos 5 minutos de vigencia y cobra el monto de hoy. Si no, si el proveedor no responde a tiempo o si no implementa `recuperarQr` (el simulado), se verifica y se anula el anterior antes de emitir otro. Un pedido pagado no admite otro QR.
- Solo la **transacción vigente** puede confirmar el pedido; el pago de una transacción anterior se comprueba con el proveedor y queda como nota «REVISAR» en la orden.
- Confirmación idempotente en Odoo (`action_confirm` una sola vez) con nota del monto cobrado.
- El pago solo confirma si el monto cobrado (`amountBob`) es igual al solicitado (`requestedBob`): todo proveedor debe informar ambos. Además se compara con el **monto registrado** en la nota al emitir; si difiere, queda por revisar. Sin esa nota se confirma y queda un WARNING (decisión de Andres, 1/1/2027).
- Antes de guardar un QR nuevo se relee el pedido: si se pagó, se anuló o cambió de cobro, el QR se anula y no se entrega.
- Sondeo del navegador cada 4 s (`GET /api/pedidos/<ref>/`) **y** webhook (`POST /api/pagos/webhook/<proveedor>/`): basta con que llegue uno.

### 1.1 Señales para las alertas

Registros `ERROR` con el campo fijo `alerta` (`lib/alertas.ts`). Las políticas de Cloud Monitoring filtran por ese campo, no por el texto: renombrarlo apaga la alerta. Solo llevan `ref`, `proveedor`, `tx` y `motivo`. **Las políticas están creadas en staging desde el 2026-12-30, salvo la de `tope_pedidos`; faltan en producción** (`DESPLIEGUE-GCP.md` §10).

| `alerta` | Cuándo | `motivo` |
|---|---|---|
| `pago_revisar` | Hay dinero sin aplicar a una orden. Una vez por pago, salvo consultas simultáneas; `sin_registrar` y `orden_inexistente` pueden repetirse | `orden_anulada`, `orden_ya_confirmada`, `no_vigente`, `monto_distinto`, `orden_inexistente`, `sin_registrar`; `prueba_semanal` no es un pago (§1.2) |
| `aviso_pago_fallido` | Un aviso con firma válida terminó en error. Un fallo aislado se resuelve con el reintento | `error_al_procesar`, `aviso_no_reconocido` |
| `cobro_por_verificar` | El cliente pide otro cobro y el anterior es de un proveedor no configurado; o recibió otro cobro con el QR anterior vencido y sin que el banco respondiera al verificarlo (`tx` es el anterior: revise siempre en ManejoQRSimple si se pagó; dos solicitudes simultáneas pueden repetirla); o la limpieza (§1.3) no pudo comprobar un pedido que anuló; o no se pudo anular un QR que no se entregó, porque el pedido cambió mientras se emitía (`tx` es ese QR, que normalmente no figura en las notas; si dos solicitudes lo compartieron, puede ser el que pagó el pedido). No prueba que haya dinero | `proveedor_no_configurado`, `vencido_sin_verificar`, `anulacion_sin_comprobar` |
| `tope_pedidos` | El sitio rechaza pedidos nuevos: llegó a `MAX_PEDIDOS_PENDIENTES_POR_HORA` pedidos sin pagar en 60 minutos (`HOSTING-WALISUMA.md` §6.3). No hay dinero en juego. Una vez cada 10 minutos por instancia, mientras siga rechazando; no lleva `ref`, `proveedor` ni `tx` | `pendientes_por_hora` |

### 1.2 Tarea diaria de control

`POST /api/tareas/diaria/` (`lib/tareas/diaria.ts`) cubre lo que las señales no ven: una nota «REVISAR» que quedó en Odoo sin su registro, y el silencio. Este control solo lee, y puede repetirse.

1. Cuenta en Odoo las notas `[revisar:` de las últimas 72 horas. No distingue las ya resueltas.
2. Avisa a `VIGILANTE_URL` (Healthchecks.io): normal si no hay ninguna, `/fail` si hay alguna o no pudo leer.
3. Los lunes emite `pago_revisar` con `motivo: "prueba_semanal"`, para probar la alerta de punta a punta.

Responde 200 si pudo leer y avisar, aunque haya pagos por revisar; 503 si no, para que Cloud Scheduler reintente. La llama Cloud Scheduler con un token OIDC de Google: se comprueban firma, emisor, vencimiento, audiencia (`TAREAS_AUDIENCIA`) y cuenta (`TAREAS_CUENTA`, con el correo verificado). Sin esas dos variables responde 404. **La tarea programada, la cuenta y el vigilante están activos en staging y faltan en producción** (`DESPLIEGUE-GCP.md` §10). La tarea no concilia los QR con el proveedor. Con la tarjeta encendida, sí concilia sus pagos (`docs/PAGOS-TARJETA.md` §5.2).

### 1.3 Limpieza de pedidos sin pagar

Último paso de la tarea diaria (`lib/tareas/limpieza.ts`). **Apagada por omisión**: solo corre con `LIMPIEZA_PEDIDOS=true` y `COMMERCE_PROVIDER=odoo`, y solo si el control de §1.2 pudo leer y avisar.

**Qué mira.** Pedidos `origin = walisuma.bo` en `draft` o `sent`, sin cambios desde que venció su cobro. El plazo es la vigencia del cobro en horas enteras, hasta que termine ese día en Bolivia, más 6 horas.

**Qué hace con cada uno.** Consulta el cobro. Si está pagado, confirma el pedido. Si no, anula todos los QR que constan en sus notas, también los vencidos, para que ManejoQRSimple los verifique otra vez con el banco (§4.1); si el banco no responde, ese día no anula el pedido. Después comprueba que hayan terminado, relee el pedido y sus notas, lo anula en Odoo con una nota y vuelve a comprobar. Si apareció un pago, lo anota y emite `pago_revisar`; si no pudo comprobarlo, emite `cobro_por_verificar` con `anulacion_sin_comprobar`. Nunca borra un pedido.

**Qué no anula.** Lo cuenta en el registro «Limpieza de pedidos terminada»:

| Cuenta | Motivo |
|---|---|
| `tarjeta` | Tuvo alguna vez un cobro con tarjeta, aunque después pasara a QR. Ese enlace no se puede anular |
| `por_revisar` | Tiene un pago anotado o en revisión |
| `sin_rastro` | Sus notas no bastan para saber qué cobros tuvo. Incluye los pedidos anteriores a esas notas y los que `web@` no puede leer |
| `sin_proveedor`, `cobro_vigente` | El proveedor no está configurado, o no da el cobro por terminado |
| `cambiaron`, `rechazados`, `con_error` | Cambió mientras se revisaba, Odoo no lo anuló, o el proveedor u Odoo fallaron |
| `sin_tiempo`, `pendientes` | Faltó tiempo; siguen al día siguiente |

`sin_comprobar` cuenta los que se anularon, o pudieron anularse, sin poder comprobar el pago: cada uno lleva su alerta.

**Tiempo.** Usa lo que sobra de los 60 segundos de Cloud Run, hasta el segundo 55, con tres pedidos a la vez y en un orden distinto cada día, para que los que siempre fallan no tapen a los demás.

**Límites**
- Odoo permite anular un pedido que cambia justo después de la relectura. Un pago o un cobro nuevo del sitio en ese instante se detecta y avisa. No se detecta que una persona lo confirme a mano en ese instante, ni un cobro que se adjunte después de la última comprobación: si se paga, avisa la notificación del proveedor.
- Un pedido web que el equipo atiende a mano debe quedar confirmado en Odoo: en presupuesto, la limpieza lo anula.
- Todo ambiente con la limpieza encendida debe tener su propio Odoo: `origin` es el mismo en staging y producción.
- La conciliación con Libélula (`docs/PAGOS-TARJETA.md` §5.2) corre antes y, si falla, ese día no hay limpieza. Los pedidos que pasaron por tarjeta se siguen saltando y se revisan a mano.

**Antes de encenderla**
- Con el Odoo real, comprobar que `web@` puede anular pedidos y leer las notas, también los asignados a otro vendedor, y que `transacción <id>` queda al final de la nota del QR.

## 2. Proveedor simulado (`PAYMENT_PROVIDER=mock`)

- Emite un QR con datos de prueba (no cobra dinero) y lo muestra con el aviso «Entorno de pruebas».
- Botón «Simular pago aprobado» (`POST /api/pedidos/<ref>/simular-pago/`), disponible **solo** fuera de producción. Con el cuerpo `{"montoBob": 1.15}` simula un pago por otro monto, que queda en revisión y emite `pago_revisar`.
- Webhook de prueba firmado con HMAC-SHA256 sobre el cuerpo crudo:

  ```bash
  CUERPO='{"transactionId":"<id>","status":"paid"}'
  FIRMA="sha256=$(printf '%s' "$CUERPO" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" -hex | sed 's/^.* //')"
  curl -fsS -X POST -H "content-type: application/json" -H "x-walisuma-signature: $FIRMA" \
       --data "$CUERPO" https://<staging>/api/pagos/webhook/mock/
  ```

- Estado en memoria: por eso staging corre con una sola instancia.
- **Prohibido en producción**: con `APP_ENV=production` la configuración lo rechaza, salvo `PAYMENTS_ALLOW_MOCK_IN_PRODUCTION=true` (solo para una demostración controlada).

## 3. Integrar el proveedor real ⚠️

Criterios para elegirlo (a validar con cada banco o pasarela; ningún dato comercial de esta lista está verificado):

| Criterio | Qué preguntar |
|---|---|
| Interoperabilidad | ¿El QR se paga desde cualquier banco boliviano (QR interoperable)? |
| API | ¿Emisión de QR por API con monto fijo, glosa y vencimiento? ¿Consulta de estado? ¿Anulación? |
| Notificación | ¿Webhook al confirmarse el pago? ¿Cómo se autentica (firma HMAC, mTLS, token)? ¿Reintentos? |
| Conciliación | ¿Devuelve el monto cobrado, la referencia y la fecha? ¿Reporte diario? |
| Ambiente de pruebas | ¿Sandbox con pagos simulados? |
| Costos y abono | Comisión por transacción, plazo de abono a la cuenta de Walisuma |

Pasos técnicos:

1. Implementar `lib/payments/<proveedor>.ts` (interfaz `QrPaymentProvider`) y sus pruebas (`tests/`), con la verificación del webhook en tiempo constante.
2. Registrarlo en `lib/payments/index.ts` y agregar su id al esquema de `PAYMENT_PROVIDER` en `lib/config.ts`, con sus variables.
3. Credenciales del proveedor en Secret Manager (nunca en variables planas) y en `CLOUD_RUN_SECRETS`.
4. Registrar en el proveedor la URL del webhook: `https://walisuma.bo/api/pagos/webhook/<proveedor>/`.
5. Probar en staging contra el sandbox: pago aprobado, QR vencido, QR regenerado, webhook duplicado, webhook con firma inválida (debe responder 401 sin efectos).
6. Retirar `PAYMENTS_ALLOW_MOCK_IN_PRODUCTION` si se hubiese usado y fijar `PAYMENT_PROVIDER=<proveedor>` en producción.

## 4. Proveedor real: QR del Banco BISA vía ManejoQRSimple (`PAYMENT_PROVIDER=manejoqr`)

**Decisión (Andres, 29/12/2026): opción (a).** El sitio no habla con el banco: llama al contrato para consumidores `/api/v1` de [ManejoQRSimple](https://github.com/segurolotengopy/ManejoQRSimple) (`docs/10-contrato-consumidores.md` de ese repositorio). ManejoQRSimple emite el QR en el banco, lo concilia y lo anula; para Walisuma, el banco será BISA cuando exista su riel (§4.4). Se descartó (b), hablar directo con BISA: dejaba las credenciales del banco en el Cloud Run del sitio y obligaba a reimplementar aquí la conciliación, la anulación con constancia, el cierre diario y la revisión manual.

```
Navegador ──► walisuma.bo (Cloud Run) ──Bearer──► ManejoQRSimple /api/v1 ──► API QR de BISA
                     ▲                                   │  (satélite: consulta autenticada,
                     └──── aviso firmado (HMAC, t=) ─────┘   conciliación, anulación, cierre)
```

### 4.1 Correspondencia con el contrato

| Sitio (`QrPaymentProvider`) | ManejoQRSimple | Notas |
|---|---|---|
| `createQr` | `POST /api/v1/cobros` | `referenciaExterna` = referencia del pedido + `.` + sufijo derivado de `idempotencyKey` (la transacción anterior de la orden, o `inicial`; si el cobro anterior era con tarjeta, se le agrega cuántos QR se emitieron). Dos emisiones simultáneas de la misma orden comparten referencia y ManejoQRSimple devuelve **un solo QR**. Si esa referencia ya terminó sin pago (`ANULADO`, `VENCIDO`, `RECHAZADO`), se emite con otra también determinista (derivada de ese cobro) y no hay un tercer intento. Si tiene un pago, no se emite (409). Si se usó con otro monto (`409 IMPORTE_DISTINTO`, por un cambio de tasa), se emite con una referencia propia del monto; el QR anterior vence solo. `monto` en texto decimal desde centavos. `horasDeVigencia` = minutos del sitio redondeados hacia arriba a horas (mínimo 1). Si la creación no trae la imagen, se pide a `GET /cobros/:id/qr`. Si el sitio no puede usar el QR emitido (monto distinto, sin QR), lo **anula**. |
| `getStatus` | `GET /api/v1/cobros/:id` | **Fuente de verdad.** No toca al banco: lee el estado que mantiene el satélite. |
| `cancel` | `GET` y `POST /api/v1/cobros/:id/anular` | Un `VENCIDO` también se anula: así ManejoQRSimple vuelve a consultar al banco y, si hubo un pago tardío, pasa el cobro a `EN_REVISION` y responde 409. Si el banco no responde (5xx o sin respuesta; un 400, 401 o 429 es un rechazo), `cancel` falla: la limpieza no anula el pedido, y el comprador recibe otro cobro solo si el anterior ya figuraba vencido y la relectura sigue sin mostrar dinero, con la señal `cobro_por_verificar`. `ANULADO` y `RECHAZADO` son definitivos y no se tocan. Cualquier 409 (`PAGADO_NO_SE_ANULA`, `PAGO_TARDIO_EN_REVISION`, `TRANSICION_*` en `PAGO_DETECTADO` o `EN_REVISION`) detiene al caso de uso, que **no emite otro QR**. |
| `parseWebhook` | Aviso `cobro.confirmado` | Cabecera `X-MQS-Firma: t=<s>,v1=<hmac>`; HMAC-SHA256 sobre `<t>.<cuerpo crudo>`, comparación en tiempo constante, tolerancia de 300 s. Es un acelerador: el caso de uso vuelve a consultar `getStatus` antes de confirmar. URL a registrar: `https://walisuma.bo/api/pagos/webhook/manejoqr/`. |

Estados: solo `CONFIRMADO` **con `pago.monto` igual a `cobro.monto`** es `paid`, y en producción (`APP_ENV=production`) nunca un pago del riel `simulado` (el demo de ManejoQRSimple: deja un `ERROR`). Un cobro confirmado por menos (resolución manual en ManejoQRSimple) o sin datos del pago queda `pending` y deja un `WARNING` en el registro: entregar o no lo decide una persona. `VENCIDO` → `expired`; `ANULADO` y `RECHAZADO` → `failed`; `BORRADOR`, `QR_ACTIVO` y `PAGO_DETECTADO` → `pending`. `EN_REVISION` → `pending` con `inReview`: hay un pago que no concilió o llegó tarde. No confirma la orden, queda anotado con `pago_revisar` y la página dice «No vuelva a pagar». El contrato no informa el monto: la nota dice «un monto no informado» y, si es el cobro vigente, su motivo es `monto_distinto` aunque el pago solo haya llegado tarde. Si una persona lo acepta en ManejoQRSimple, el cobro pasa a `CONFIRMADO` y la orden se confirma.

### 4.2 Credenciales y configuración

| Variable | Dónde vive | Qué es en ManejoQRSimple |
|---|---|---|
| `MANEJOQR_API_URL` | Variable de Cloud Run (`https` obligatorio fuera de local) | URL de su API |
| `MANEJOQR_API_TOKEN` | Secret Manager del proyecto del sitio | `CONSUMIDOR_TOKEN_WALISUMA` |
| `PAYMENT_WEBHOOK_SECRET` | Secret Manager del proyecto del sitio | `CONSUMIDOR_AVISO_SECRETO_WALISUMA` |
| `MANEJOQR_TIMEOUT_MS` | Variable (10 000 por defecto) | — |
| `MANEJOQR_MAX_QR_POR_HORA` | Variable (40 por defecto, por instancia) | Por debajo de `CONSUMIDOR_MAX_QRS_POR_HORA` (60) |

Las credenciales de BISA viven **solo** en ManejoQRSimple (su archivo de cuenta, fuera de git). En ManejoQRSimple, el consumidor `walisuma` cobra en una única cuenta fija (`CONSUMIDOR_CUENTA_WALISUMA=<alias>`), la de BISA de Walisuma. Tiene además un cupo de QR por hora (60 por defecto).

### 4.3 Disponibilidad y conciliación

- Si ManejoQRSimple no responde, responde 429 o 5xx, o el banco rechaza la emisión, el cliente recibe un 503 con «El cobro con QR no está disponible en este momento». Un 409 recibe un mensaje propio («La orden ya fue pagada» o «El pago anterior está en revisión»). El código del contrato queda en el registro, nunca el token ni la URL. El sitio no reintenta solo: cada intento gasta cupo.
- **Cupo:** ManejoQRSimple limita las emisiones por hora del consumidor. Volver a pedir un QR vigente no gasta cupo si se puede recuperar (§1). Para que las emisiones nuevas no lo agoten, el sitio aplica antes un tope propio (`MANEJOQR_MAX_QR_POR_HORA`) en cada instancia. Es en memoria: con varias instancias se multiplica por su número.
- Conciliación: el estado de cada transacción sale de `GET /api/v1/cobros/:id`. Para un cierre, `GET /api/v1/cobros?desde=&hasta=` (aún no lo usa el sitio). El cierre diario contra el banco y los abonos sin cobro los resuelve ManejoQRSimple.
- La referencia del pedido viaja como glosa opaca. ManejoQRSimple no recibe datos de la clienta.

### 4.4 Qué falta para usarlo en producción

1. **ManejoQRSimple con riel BISA:**
   - un adaptador `bisa-gateway` (`QrProvider` + `PaymentWatcher`), con origen `api-bisa`, y su satélite;
   - que `crearCobro` del contrato tome el proveedor de la cuenta del consumidor: hoy fija `baneco` (`packages/functions/src/api/consumidores.ts`).

   **No se puede escribir hasta tener la especificación de BISA**: esa regla de ManejoQRSimple prohíbe inventar endpoints.
2. **ManejoQRSimple en producción** (sus decisiones 28 y 29, Cloud Run + Firebase; D3 a D12 pendientes).
3. Alta del consumidor `walisuma` (token, cuenta y URL/secreto del aviso) y secretos en el Secret Manager del sitio.
4. Pruebas en staging del §3, paso 5: pago aprobado, vencido, regenerado, aviso duplicado y aviso con firma inválida (401 sin efectos).
5. Pendientes de la revisión de seguridad del 29/12/2026, con compromiso a 30 días y antes del paso 4:
   - **(MEDIUM)** un solo visitante puede agotar el tope local (unas 36 emisiones por hora en el checkout), y entonces la instancia deja de cobrar hasta el final de la hora; el tope tampoco se comparte entre instancias. Regenerar quedó limitado a 5 QR por pedido (§1). Falta un contador compartido.

     Desde el PR 60 se devuelve el mismo QR mientras siga vigente, así que repetir la solicitud no gasta el tope si se puede recuperar (§1).
   - ~~**(LOW)** al confirmar, comparar el monto con el registrado en `attachPayment`~~: hecho (PR 70, §1).

## 5. Preguntas para el Banco BISA

Las páginas públicas de BISA ([Bisa QR para Empresas](https://www.bisa.com/empresas/bisa-QR), [cobranza en línea SIP](https://www.bisa.com/empresas/QR-bisa/cobranza-en-linea/sip), [PyME](https://www.bisa.com/pyme/corbo-QR-negocios), revisadas el 29/12/2026) solo dicen esto:

- el cobro QR empresarial vive en la **plataforma SIP**;
- se paga desde cualquier entidad financiera de Bolivia;
- los fondos están disponibles de inmediato;
- hay una **«API Key para una integración segura y sencilla a e-commerce»**;
- para habilitarse se necesita una cuenta activa, un formulario y una solicitud en agencia o con el oficial de negocios.

No hay documentación técnica pública. Preguntas para el oficial de negocios:

1. **Especificación:** manual de la API de SIP (OpenAPI o PDF), versión y ambiente de pruebas (sandbox) con pagos simulados.
2. **Emisión:** QR **dinámico** con monto fijo en BOB, glosa (referencia del pedido) y vencimiento. ¿Con qué granularidad vence (por hora o por día)? ¿Devuelve la cadena EMV, la imagen o ambas?
3. **Consulta:** ¿hay consulta del estado de un QR por su identificador? ¿Hay listado de los QR pagados en una fecha, para el cierre diario?
4. **Anulación:** ¿se puede anular un QR pendiente? ¿Qué responde sobre uno ya pagado o ya anulado?
5. **Notificación:** ¿hay webhook o *callback* de pago? ¿Cómo se autentica (HMAC, mTLS, token)? ¿Desde qué IP llega y cómo reintenta?
6. **Autenticación de la API:** ¿solo la API Key, o también usuario y contraseña, OAuth o certificado? ¿Cuánto dura la clave, cómo se rota y se filtra por IP de origen?
7. **Conciliación:** ¿qué datos trae cada pago (monto, fecha y hora con zona, referencia, banco de origen)? ¿Hay un reporte diario?
8. **Límites y disponibilidad:** límites de uso por minuto y por día, monto máximo por QR, nivel de servicio y ventanas de mantenimiento.
9. **Costos:** comisión por transacción y costo de habilitar la API. Sirve para confirmar que el QR no tiene costo.
10. **Habilitación:** requisitos para Walisuma (tipo de cuenta, contrato, documentos) y plazo. ¿Se pueden habilitar varios usuarios o cajas para separar el sitio de otras cobranzas?
