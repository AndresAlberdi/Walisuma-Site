# Cobro con QR

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: contrato del proveedor, proveedor simulado y criterios para integrar uno real |

El sitio cobra en **bolivianos** con un **QR interoperable** que el cliente paga desde la aplicación de su banco. El proveedor (banco o pasarela) está **por definir**: el código depende de una interfaz y hoy incluye un proveedor simulado para desarrollo y staging.

## 1. Contrato

`lib/payments/types.ts`:

| Método | Responsabilidad |
|---|---|
| `createQr({ orderRef, amountBob, description, expiresInMinutes })` | Emite el QR y devuelve `transactionId`, el contenido a codificar (`qrPayload`) o la imagen (`qrImage`) y el vencimiento |
| `getStatus(transactionId)` | Consulta el estado: `pending`, `paid`, `expired` o `failed` |
| `cancel?(transactionId)` | Anula un QR pendiente al regenerarlo (si el proveedor lo permite) |
| `parseWebhook(rawBody, headers)` | **Verifica la autenticidad** de la notificación y la interpreta; debe lanzar error si la firma no es válida |

El caso de uso (`lib/checkout/servicio.ts`) ya resuelve lo que es común a cualquier proveedor:

- Monto en BOB calculado en centavos enteros con la tasa vigente; la tasa queda anotada en el pedido.
- Un solo QR vigente por pedido; regenerar anula el anterior; un pedido pagado no admite otro QR.
- Solo la **transacción vigente** puede confirmar el pedido; los eventos de transacciones anteriores se ignoran.
- Confirmación idempotente en Odoo (`action_confirm` una sola vez) con nota del monto cobrado.
- Sondeo del navegador cada 4 s (`GET /api/pedidos/<ref>/`) **y** webhook (`POST /api/pagos/webhook/<proveedor>/`): basta con que llegue uno.

## 2. Proveedor simulado (`PAYMENT_PROVIDER=mock`)

- Emite un QR con datos de prueba (no cobra dinero) y lo muestra con el aviso «Entorno de pruebas».
- Botón «Simular pago aprobado» (`POST /api/pedidos/<ref>/simular-pago/`), disponible **solo** fuera de producción.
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
