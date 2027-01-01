# Arquitectura de walisuma.bo

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: sitio headless sobre Next.js, integración con Odoo y cobro por QR |
| 1.1 | 2026-12-17 | §5: el límite por IP usa la dirección que agrega Cloud Run, no la que envía el visitante |
| 1.2 | 2026-12-29 | §1: tipo de cambio oficial del BCB desde Odoo; sin tasa fija en producción |
| 1.3 | 2026-12-30 | §5: número de proxies de confianza configurable (`TRUSTED_PROXY_HOPS`) y tope de memoria del límite por IP |
| 1.4 | 2026-12-30 | §5: anti-bot del pago con Cloudflare Turnstile, apagado sin claves salvo en producción, que las exige |
| 1.5 | 2026-12-30 | §5: el control de mismo origen no usa `X-Forwarded-Host` |
| 1.6 | 2026-12-30 | §5: riesgos aceptados con fecha de vencimiento |

## 1. Contexto y objetivo

walisuma.bo era un WordPress con WooCommerce (tema Uncode). Este repositorio lo reemplaza con un sitio **headless**: la interfaz replica el diseño, el contenido y las URL del original, y toda la lógica comercial (catálogo, precios, stock, clientes y pedidos) vive en el **Odoo** de Walisuma, al que el sitio accede por su API. El cobro se hace con **QR** en bolivianos.

Decisiones tomadas con el propietario:

| Tema | Decisión |
|---|---|
| Arquitectura | Headless: Next.js en Cloud Run; Odoo es la fuente de verdad |
| Odoo | Aún no desplegado: la integración se programó contra su API pública (JSON-2 y JSON-RPC) y se probó con un Odoo simulado |
| Proveedor de QR | Por definir: interfaz abstracta y proveedor simulado |
| Moneda | Precios en USD; el cobro es en BOB con el tipo de cambio oficial (TCO) del BCB que carga Odoo (`walisuma_bcb_rate`); con tasa vencida no se cobra (`INTEGRACION-ODOO.md` §2.2.1). Tasa fija solo fuera de producción |

## 2. Vista general

```mermaid
flowchart LR
  U[Cliente<br/>navegador] -->|HTTPS| CR[Cloud Run<br/>Next.js 16]
  CR -->|JSON-2 / JSON-RPC<br/>clave API| O[(Odoo<br/>catálogo, precios,<br/>stock, pedidos, CRM)]
  CR -->|crear QR / consultar| P[Proveedor QR<br/>banco o pasarela]
  P -->|webhook firmado| CR
  O -->|acción automática<br/>POST /api/revalidar/| CR
  SM[(Secret Manager)] -.->|secretos al arrancar| CR
  GH[GitHub Actions<br/>estándar DevSecOps] -->|WIF, imagen firmada| AR[(Artifact Registry)] --> CR
```

| Componente | Responsabilidad |
|---|---|
| `app/` | Páginas (App Router) y API (`app/api/**`). Mismas URL que WordPress, con barra final |
| `components/` | Interfaz: cabecera, bloques, ficha de producto, carrito y pago |
| `lib/commerce/` | Modelo de dominio y contrato `CommerceProvider`: semilla (`seed`) u Odoo (`odoo`) |
| `lib/odoo/` | Cliente de Odoo, mapeo al dominio, proveedor y carga del catálogo |
| `lib/payments/` | Contrato `QrPaymentProvider` y proveedor simulado |
| `lib/checkout/` | Caso de uso de compra: cotizar, crear pedido, emitir QR, conciliar pagos |
| `lib/security/` | Token de pedido (HMAC) y límite de solicitudes |
| `data/seed/` + `public/media/` | Catálogo y medios importados de walisuma.bo (`npm run importar:woocommerce`) |

## 3. Flujo de compra

```mermaid
sequenceDiagram
  participant C as Cliente
  participant S as Sitio (Cloud Run)
  participant O as Odoo
  participant Q as Proveedor QR
  C->>S: Carrito (localStorage) → POST /api/carrito/cotizar/
  S->>O: Catálogo y precios (caché 5 min)
  S-->>C: Cotización recalculada en el servidor
  C->>S: POST /api/checkout/ (datos + aceptación de términos)
  S->>O: res.partner (buscar/crear) y sale.order en borrador
  S->>O: Tipo de cambio USD→BOB
  S->>Q: createQr(monto en BOB, referencia del pedido)
  S->>O: reference = proveedor:transacción + nota en el pedido
  S-->>C: Referencia, token del pedido y QR
  loop cada 4 s
    C->>S: GET /api/pedidos/<ref>/ (cabecera x-pedido-token)
    S->>Q: getStatus (si sigue pendiente)
  end
  Q-->>S: Webhook firmado: pagado
  S->>O: action_confirm + nota con el monto cobrado (idempotente)
  S-->>C: Pago confirmado
```

Reglas de negocio relevantes:

- **El precio lo decide el servidor.** El carrito guarda solo la selección; cada cotización y cada pedido recalculan precios desde el catálogo (Odoo). Un precio manipulado en el navegador no tiene efecto.
- **Conversión a BOB en centavos enteros** (`lib/currency.ts`) en el momento de emitir el QR; la tasa aplicada se informa al cliente y se anota en el pedido.
- **Un QR vigente por pedido, y hasta 5 en total.** Pedirlo otra vez entrega el mismo mientras se pueda recuperar (condiciones en `PAGOS-QR.md` §1); si no, se anula el anterior (si el proveedor lo permite) antes de emitir otro. Solo la transacción vigente puede confirmar el pago; un pedido pagado no admite otro QR.
- **Confirmación idempotente.** Un webhook repetido no confirma dos veces ni duplica notas.
- **Ningún pago se descarta.** Un pago real que no puede confirmar la orden (anulada, ya confirmada, cobro no vigente o monto distinto del solicitado) deja una nota «REVISAR» en la orden de Odoo y un registro `ERROR` con la señal `pago_revisar` (`lib/alertas.ts`). Si Odoo no la guarda, la solicitud falla para que se reintente. No hay reembolso ni reactivación automáticos. **La nota no avisa a nadie**: antes de vender hay que crear las alertas de Cloud Monitoring sobre estas señales ([PAGOS-QR.md](PAGOS-QR.md) §1.1).
- **Pedido privado.** El pedido exige un token HMAC **con vencimiento** (`v2.<vencimiento>.<firma>`; el vencimiento va dentro de lo firmado y la vigencia se fija con `ORDER_TOKEN_TTL_DAYS`, 30 días por defecto). Sin token, con uno falso o con uno vencido responde 404 con el mismo mensaje que un pedido inexistente. No hay revocación por token: para invalidar todos de inmediato se rota `ORDER_TOKEN_SECRET`. La página lo recibe en el fragmento (`/pago/pedido/<ref>/#t=<token>`), que el navegador no envía al servidor, y la API en la cabecera `x-pedido-token`: el token no queda en los registros de solicitudes del alojamiento ni en el Referer. Por compatibilidad, la API acepta todavía `?t=`, y la página pasa al fragmento un enlace anterior con `?t=`.

## 4. Caché y rendimiento

Next.js 16 con *Cache Components* y prerenderizado parcial: el armazón de cada página es estático y los datos se resuelven en el servidor bajo `<Suspense>`.

| Dato | Caché | Invalidación |
|---|---|---|
| Catálogo | `'use cache'`, revalidación 5 min, expira 1 h, etiqueta `catalogo` | `POST /api/revalidar/` (acción automática de Odoo) |
| Tipo de cambio | revalidación 10 min, etiqueta `tasa` | idem |
| Imágenes de Odoo | `/api/media/odoo/<modelo>/<id>/<versión>/`, inmutables (la versión es `write_date`) | cambia la URL |
| Medios estáticos | `/media/**`, un año | nombre de archivo |

El catálogo nunca se incrusta en la compilación (`connection()` lo difiere a la solicitud), así que la misma imagen sirve a staging y a producción.

## 5. Seguridad

| Control | Implementación |
|---|---|
| Secretos | Solo en Secret Manager, montados como variables; la SA de runtime lee únicamente los suyos (CR-01, CR-04) |
| Clave de Odoo | Usuario técnico dedicado con permisos mínimos (ver `INTEGRACION-ODOO.md`); nunca llega al navegador |
| CSRF | Las API que modifican estado exigen mismo origen: `Origin` debe coincidir con `Host` o con `SITE_URL`. No se usa `X-Forwarded-Host` |
| Abuso | Límite por IP en memoria por instancia en cotizar, checkout, QR y contacto. La IP es el último valor de `X-Forwarded-For` (lo agrega Cloud Run); con proxies propios delante (Firebase Hosting, balanceador) se fija su número en `TRUSTED_PROXY_HOPS` (0 por defecto), tras medirlo en staging. Con un valor mayor que 0, una llamada directa a `*.run.app` puede falsificar la IP (evadir el límite o gastar el cupo de otra persona), así que no reemplaza los controles de D6 (`HOSTING-WALISUMA.md` §6.3). Se guardan como máximo 10.000 ventanas por instancia; tamaño máximo de cuerpo |
| Anti-bot | Cloudflare Turnstile en el pago y al emitir otro QR, apagado mientras no existan `TURNSTILE_SITE_KEY` y `TURNSTILE_SECRET_KEY`; en producción son obligatorias. Lo verifica el servidor antes de crear la orden o el QR; el token es de un solo uso y vale solo para su acción. Si Cloudflare no responde, falla cerrado (503): no se vende hasta que vuelva o se ponga `TURNSTILE_DISABLED_IN_PRODUCTION=true` y se retiren las claves. El servidor no envía a Cloudflare la IP ni datos del pedido. El navegador sí le envía la dirección de la página, por lo que el token del pedido se quita de la URL mientras el control está visible y se repone después |
| Webhook | Firma HMAC-SHA256 en comparación de tiempo constante; solo la transacción vigente confirma |
| Cabeceras | CSP con un solo origen externo, `https://challenges.cloudflare.com` (`script-src` y `frame-src`), HSTS con preload, `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy` |
| Proxy de imágenes | Lista blanca de modelos y campos, detección de tipo real, rechaza SVG |
| Errores | Mensajes genéricos al cliente; detalle solo en registros (sin datos personales ni claves) |
| Contenedor | Distroless Debian 13, usuario `nonroot`, sin shell; Trivy sin hallazgos HIGH/CRITICAL al 2026-12-15 |
| Indexación | Solo se indexa con `APP_ENV=production`: fuera de producción, `proxy.ts` envía `X-Robots-Tag: noindex`. `robots.txt` no bloquea las páginas con `noindex`, para que el rastreador pueda leerlo |

La CSP admite `'unsafe-inline'` en scripts porque el prerenderizado parcial inserta scripts de hidratación en línea; usar *nonces* obligaría a renderizar todo por solicitud. Se compensa con `default-src 'self'` y un único origen externo, el de Turnstile. Ese origen va en todas las páginas: al navegar desde el carrito sin recargar rige la CSP de la primera página abierta, y con la excepción solo en `/pago/` el anti-bot no cargaría.

### Riesgos aceptados con vencimiento

| Riesgo | Aceptado por | Vence | Qué se hace al vencer |
|---|---|---|---|
| 22 avisos HIGH de firebase-tools 15.28.1, que solo se usa en el pipeline: 21 de `tar` 7.5.24 y 1 de `basic-ftp` 5.3.1 (`GHSA-c475-qrg2-pj4r`). No son alcanzables con los comandos que se usan aquí | Andres, 2026-12-30 (aprobación del PR 48) | **2027-03-30** | Actualizar firebase-tools desde el estándar (la 16.0.1 no los trae) o pedir a Andres una aceptación nueva |

**El CI no muestra estos avisos:** el lockfile está en `.github/herramientas-node/` con un nombre que los escáneres no reconocen. La lista completa está en SeguridadGeneral (`02-pipelines/config/herramientas-node/riesgos-aceptados.json`) y su registro de vencimientos avisa de la fecha. Su revisión semanal vigila el lockfile del estándar, no esta copia, que solo cambia al volver a copiarla. Las excepciones que sí aplica el CI están en `.devsecops.yml`.

## 6. Estado en memoria y escalado

Con `COMMERCE_PROVIDER=seed` los pedidos, y con `PAYMENT_PROVIDER=mock` las transacciones, viven en la memoria del proceso. Por eso staging corre con **una sola instancia** (`--max-instances 1`). Con Odoo y un proveedor de QR real el servicio no guarda estado y escala horizontalmente; el límite de solicitudes por IP es por instancia (protección básica: el WAF queda como opción, CR-09).

## 7. Calidad

| Verificación | Comando | Resultado al 2026-12-15 |
|---|---|---|
| Tipos + lint | `npm run lint` | sin errores |
| Pruebas + cobertura | `npm test -- --run --coverage` | 55 pruebas; cobertura de líneas > 85 % (mínimo 70 %) |
| Compilación | `npm run build` | 27 rutas |
| Extremo a extremo | Playwright: tienda → producto → carrito → pago → QR → pago simulado | sin errores de consola, también contra el contenedor |
| Imagen | Hadolint (umbral warning), Trivy (HIGH/CRITICAL) | sin hallazgos |
