# Integración con Odoo

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: configuración de Odoo, usuario técnico, carga del catálogo y conexión del sitio |
| 1.1 | 2026-12-29 | §2.2: tipo de cambio oficial (TCO) del BCB con el módulo `walisuma_bcb_rate`, vigencia y bloqueo del cobro con tasa vencida; §8: verificaciones pendientes contra el Odoo real |
| 1.2 | 2027-01-01 | §2.4: permiso para crear fichas de clientes y vencimiento de la clave de `web@`; §8.1: guion de comprobación de solo lectura |

El sitio trata a Odoo como **fuente de verdad** de catálogo, precios, stock, clientes y pedidos. Mientras Odoo no esté desplegado, el sitio funciona con el catálogo semilla (`COMMERCE_PROVIDER=seed`). Esta guía lleva de un Odoo recién instalado a un sitio conectado; los pasos marcados con ⚠️ requieren una decisión o un dato del propietario.

## 1. Protocolos admitidos

| `ODOO_PROTOCOL` | Versión de Odoo | Endpoint | Autenticación |
|---|---|---|---|
| `json2` (predeterminado) | 19 o superior | `POST /json/2/<modelo>/<método>` | `Authorization: bearer <clave>` + `X-Odoo-Database` |
| `jsonrpc` | 16 a 18 (también 19) | `POST /jsonrpc` (`execute_kw`) | usuario (`ODOO_LOGIN`) + clave API |

Odoo anunció el retiro de XML-RPC/JSON-RPC externos en favor de JSON-2 (verificar el calendario en la documentación de la versión instalada). Si el Odoo nuevo es 19 o superior, use `json2`.

## 2. Preparar Odoo

### 2.1 Módulos

| Módulo | Para qué | ¿Obligatorio? |
|---|---|---|
| Ventas (`sale_management`) | Pedidos de venta, listas de precios | Sí |
| Inventario (`stock`) | Stock por variante (`ODOO_TRACK_STOCK=true`) | Recomendado |
| Sitio web / eCommerce (`website_sale`) | Categorías de eCommerce (`product.public.category`), publicación (`is_published`) e imágenes extra | Recomendado ⚠️ |
| CRM (`crm`) | Formulario de contacto → oportunidad (`crm.lead`) | Recomendado |

⚠️ **Decisión:** con `website_sale` el árbol de categorías del sitio es el de eCommerce y se publica producto por producto (`ODOO_CATEGORY_MODEL=product.public.category`, `ODOO_PUBLISHED_FIELD=is_published`). Sin él, se usan las categorías internas de producto con una raíz dedicada (`ODOO_CATEGORY_MODEL=product.category`, `ODOO_CATEGORY_ROOT_ID=<id>`), para no exponer categorías internas.

### 2.2 Monedas y listas de precios

1. *Contabilidad/Facturación → Configuración → Monedas:* active **USD** y **BOB**. La moneda de la compañía debe ser **BOB** (⚠️ confirmar con Walisuma): así la tasa la lleva el USD.
2. Instale el módulo **`walisuma_bcb_rate`** (repositorio privado `walisuma-odoo-addons`), que carga cada día el tipo de cambio oficial del BCB como tasa del USD (§2.2.1). El sitio calcula BOB por USD como `rate(BOB) / rate(USD)`; con `EXCHANGE_RATE_SOURCE=fixed` usa `EXCHANGE_RATE_USD_BOB`, **prohibido en producción**.
3. *Ventas → Configuración → Ajustes:* active **Listas de precios**.
4. Cree la lista **«Web USD»** en moneda USD. Anote su id (URL del registro): es `ODOO_PRICELIST_ID`.

Precio de cada variante en el sitio, en orden:
1. Ítem de la lista USD con precio fijo para la variante.
2. Ítem de la lista USD con precio fijo para la plantilla.
3. Precio de venta (`lst_price`) convertido a USD con la tasa de Odoo.

Solo cuentan los ítems vigentes (fechas) con cantidad mínima ≤ 1.

#### 2.2.1 Tipo de cambio oficial del BCB

**Fuente (verificada el 29/12/2026 en www.bcb.gob.bo).** Desde la unificación cambiaria de noviembre de 2025 el BCB opera un régimen de tipo de cambio flexible y publica **un único Tipo de Cambio Oficial (TCO)** del dólar: la mediana ponderada por monto de las compras de USD de los bancos con sus clientes. Ya **no hay cotización oficial de compra y de venta**; el «valor referencial de venta» solo rigió entre el 1/12/2025 y el 26/6/2026. Decisión del propietario: se cobra con el **TCO, sin margen**.

| Aspecto | Comportamiento observado |
|---|---|
| Publicación | El TCO con **vigencia** el día D se publica la tarde del día D−1 (**fecha de corte**). El 29/12 a las 18:30 ya estaba el del 30/12 |
| Días | Una tabla por día hábil (número correlativo, p. ej. «244-26»). Fines de semana y feriados rige el último TCO |
| Variación | Flotante: 11,69 → 11,80 entre dos días hábiles (≈ 1 %). Un valor fijo como 6,96 cobra mal |
| Formato | Sin API ni servicio web. HTML de la tabla del día: `/librerias/indicadores/otras/otras_imprimir.php?qdd=DD&qmm=MM&qaa=AAAA` (también `otras_imprimir2XLS.php` y `otras_imprimirODS.php`); resumen: `/bcb_tco_publico_ultima_cotizacion.php`. Separador decimal: punto en la tabla, coma en el resumen |
| Trampa | Una fecha sin tabla (feriado, fin de semana) **devuelve la siguiente tabla disponible**, y una futura sin publicar responde «No existen datos registrados»: hay que validar la fecha de la tabla devuelta |
| Uso automatizado | `robots.txt` no restringe esas rutas y pide `Crawl-delay: 10` |

**Módulo de Odoo `walisuma_bcb_rate`** (repositorio propio, privado):

| Pieza | Diseño |
|---|---|
| Cron | Dos veces al día (19:30 y 07:30, hora de La Paz). Pide la tabla de **hoy** y la de **mañana**, por separado (la falla de una no frena a la otra), valida que la fecha de la tabla coincida con la pedida y escribe o actualiza `res.currency.rate` del USD con `name = fecha de vigencia` y `rate = 1/TCO`. Idempotente |
| Validación | TCO entre 1 y 100, variación ≤ 10 % respecto de la última tasa del BCB o de una manual posterior (si no, no escribe y alerta), número de tabla registrado |
| Respaldo | Si el BCB no responde, **no inventa una tasa**: Odoo sigue con la última (rige fines de semana) y el sitio aplica su regla de vigencia. Carga manual posible desde *Monedas* |
| Alerta | Desde el primer fallo: actividad para el grupo «Tipo de cambio BCB» y registro con nivel de error; el estado de la última sincronización queda visible en Ajustes |
| Trazabilidad | En la tasa: origen (`bcb` / `manual`), número de tabla del BCB y momento de la descarga |

**Lectura desde el sitio.** `getExchangeRate()` toma **valor y fecha de vigencia del mismo registro**: la última `res.currency.rate` de USD (y de BOB, si la tiene) con `name ≤ hoy` en hora de Bolivia (UTC−4); con `ODOO_COMPANY_ID`, solo de esa compañía o compartidas. No usa el campo calculado `res.currency.rate`, que Odoo evalúa con la fecha y la compañía del usuario técnico: con su zona en UTC, entre las 20:00 y las 24:00 de La Paz ya devolvería el TCO de mañana. Si USD y BOB tienen tasas, la fecha informada es la más antigua. Requiere que `name` sea un campo fecha (Odoo 13 o superior). Caché de 10 minutos (hasta ~11 con la revalidación) para los montos referenciales que se muestran: en ese lapso la interfaz puede mostrar u ocultar el aproximado en BOB con un estado anterior, pero el cobro consulta la tasa sin caché y es el servidor el que lo rechaza.

| Antigüedad de la tasa | Sitio |
|---|---|
| ≤ `EXCHANGE_RATE_MAX_AGE_DAYS` (4 por defecto: cubre un fin de semana largo con feriado) | Muestra el aproximado en BOB y cobra con esa tasa; el QR, la nota del pedido y la página de pago informan la tasa y su fecha de vigencia |
| Mayor, o sin tasas | **No crea el pedido ni emite QR** (HTTP 503 con un mensaje para el cliente), oculta los montos en BOB y deja en el registro `Tipo de cambio de Odoo vencido` |

> Cada proveedor de pago (tarjetas con Libélula, QR del Banco BISA) recibe el monto en BOB ya calculado por `montoEnBob()` con esta tasa: ningún proveedor debe convertir por su cuenta.

### 2.3 Producto de envío (opcional)

Cree un producto de tipo **servicio** «Envío» y anote su id en `ODOO_SHIPPING_PRODUCT_ID`: el costo de envío elegido se agrega como línea del pedido con su precio. ⚠️ Es **obligatorio si algún método de envío tiene costo** (`SHIPPING_METHODS`; por defecto La Paz $5 y nacional $15): sin él, el pedido con envío pagado se rechaza. El recojo en tienda ($0) solo se anota en la nota del pedido.

### 2.4 Usuarios técnicos y claves API

Se usan **dos** usuarios, con permisos distintos:

| Usuario | Uso | Permisos | Vida de la clave |
|---|---|---|---|
| `web@walisuma.bo` (sitio) | Lo usa el sitio en producción | Ventas: *Usuario: todos los documentos*; CRM: *Usuario*; Inventario: *Usuario* (lectura de stock); si no se instala CRM, **Contactos: *Creación***. Sin acceso a Ajustes ni Contabilidad | **90 días como máximo** en Odoo 19 (ver abajo), en Secret Manager |
| Su usuario administrador | Carga inicial del catálogo (sección 3) | Administrador (crea identificadores externos `ir.model.data`, que requieren *Ajustes*) | Temporal: revóquela al terminar |

Para crear la clave: inicie sesión con el usuario → *Mis preferencias → Seguridad de la cuenta → Nueva clave API*. Odoo la muestra **una sola vez**.

> 🔒 No pegue la clave en chats, correos ni tickets. Para la nube va directo a Secret Manager (`infra/gcp/bootstrap-gcp.sh --con-odoo` la pide sin eco). Para uso local, en `.env.local` (excluido de git).

**Crear fichas de clientes.** En Odoo 19, con CRM instalado (§2.1) el permiso de Ventas ya deja crear fichas (`res.partner`), sin borrarlas. **Sin CRM, Ventas solo deja leerlas** y fallaría la compra de todo cliente nuevo: haría falta *Contactos: Creación* (`base.group_partner_manager`), que también permite **borrarlas**. Por eso conviene CRM. Fuente: los `ir.model.access.csv` de `base`, `sale` y `crm`, consultados el 2027-01-01. El guion del §8.1 indica si el permiso falta.

⚠️ **La clave de `web@` vence.** Odoo 19 solo deja crear claves sin vencimiento a un administrador; a un usuario interno le admite 90 días como máximo (`odoo/addons/base/models/res_users.py`, `_check_expiration_date`, y `api_key_duration` del grupo *Role / User*). Al vencer, el sitio deja de leer el catálogo y de registrar pedidos. No lo resuelva haciendo administrador a `web@`. Falta decidir, antes de producción, quién la renueva y qué servicio externo lo recuerda con anticipación.

### 2.5 Red

El sitio llama a Odoo desde Cloud Run por internet: Odoo debe publicarse con **HTTPS** válido. Si Odoo queda en una red privada de GCP, configure salida directa a VPC (CR-10 del estándar: `red`, `subred`, `salida_vpc` en `.devsecops.yml`).

## 3. Cargar el catálogo de walisuma.bo en Odoo

`npm run cargar:odoo` crea en Odoo las 12 categorías, los atributos, los 57 productos con sus imágenes y los precios en USD por variante, a partir de `data/seed/catalog.json`. Es **idempotente** (identificadores externos `walisuma_web.*`): repetirlo actualiza sin duplicar.

```bash
export ODOO_URL=https://erp.walisuma.bo ODOO_DB=walisuma ODOO_PRICELIST_ID=7 \
       ODOO_CATEGORY_MODEL=product.public.category
read -rs ODOO_API_KEY && export ODOO_API_KEY   # clave del administrador, sin eco
```

```bash
npm run cargar:odoo
```

La primera ejecución es una **simulación**: solo lee Odoo y muestra lo que haría. ⚠️ Revise el resumen y las advertencias; después aplique:

```bash
npm run cargar:odoo -- --aplicar
```

Qué hace y qué no:

| Hace | No hace |
|---|---|
| Crea categorías (con jerarquía), atributos y valores | No modifica las líneas de atributo de productos ya existentes (podría archivar variantes con historial) |
| Crea plantillas con descripción, imagen principal, categorías y publicación | No carga stock (se registra con un ajuste de inventario) |
| Fija precio USD por variante en la lista «Web USD» y `list_price` en la moneda de la compañía | No borra nada |
| Archiva las combinaciones que Odoo genera y que el sitio original no vendía, y las variantes con precio 0 | No toca pedidos ni clientes |

Observaciones conocidas del catálogo original (se informan como advertencias): las variantes 7536 («Guantes Lita») y 7568 («Bufanda Telar Premium») tenían precio 0 y quedan archivadas.

Al terminar: **revoque la clave del administrador**.

## 4. Conectar el sitio

| Variable | Valor |
|---|---|
| `COMMERCE_PROVIDER` | `odoo` |
| `ODOO_URL`, `ODOO_DB` | URL HTTPS y base de datos |
| `ODOO_API_KEY` | Secret Manager: `walisuma-odoo-api-key` (usuario `web@`) |
| `ODOO_PROTOCOL` | `json2` (o `jsonrpc` + `ODOO_LOGIN`) |
| `ODOO_PRICELIST_ID` | Lista «Web USD» |
| `ODOO_CATEGORY_MODEL` / `ODOO_CATEGORY_ROOT_ID` | Sección 2.1 |
| `ODOO_PUBLISHED_FIELD` | `is_published` con `website_sale` |
| `ODOO_TRACK_STOCK` | `true` si se lleva stock (oculta lo agotado) |
| `ODOO_EXTRA_IMAGES` | `true` para la galería (`product.image`, `website_sale`) |
| `EXCHANGE_RATE_SOURCE` | `odoo` |

En la nube: `infra/gcp/bootstrap-gcp.sh --project <id> --ambiente <amb> --con-odoo` crea el secreto y fija las variables (ver `DESPLIEGUE-GCP.md`). Verificación inmediata: la tienda muestra los productos de Odoo y `/api/carrito/cotizar/` responde con precios de la lista USD.

## 5. Qué escribe el sitio en Odoo

| Evento | Modelo | Datos |
|---|---|---|
| Compra | `res.partner` | Busca el correo exacto en `email_normalized` (sin distinguir mayúsculas); reutiliza el contacto solo si también coincide el nombre, sin contar mayúsculas, tildes ni espacios repetidos (si hay varios, el más antiguo). Si no, crea uno con nombre, correo, teléfono, documento y dirección. Quien escriba su nombre de otra forma tendrá otra ficha: se unen a mano en Odoo |
| Compra | Nota interna de `sale.order` | Teléfono y documento escritos en esa compra. No van en `note`, que Odoo imprime en la cotización y muestra en el portal del cliente (la dirección y las notas del cliente sí van ahí). Aparte, Odoo muestra al cliente el documento y el teléfono de su propia ficha |
| Compra | `sale.order` (borrador) | Lista «Web USD», líneas por variante (Odoo aplica el precio de la lista), línea de envío, `origin = walisuma.bo` y nota con entrega, dirección y notas del cliente. La referencia que ve el cliente es el número del pedido de Odoo (p. ej. `S00012`) |
| QR emitido | `sale.order` | `reference = <proveedor>:<transacción>` y nota con monto en BOB y tasa |
| Pago confirmado | `sale.order` | `action_confirm` + nota con monto cobrado y fecha (idempotente) |
| Pedido sin pagar, con `LIMPIEZA_PEDIDOS=true` | `sale.order` | `action_cancel` y nota, una vez al día (`docs/PAGOS-QR.md` §1.3) |
| Contacto | `crm.lead` | Nombre, correo, teléfono y mensaje |

Modelos que el sitio **lee**: `product.template`, `product.product`, `product.template.attribute.value`, categorías, `product.image`, `product.pricelist(.item)`, `res.currency`, `sale.order(.line)`.

## 6. Actualización del catálogo en el sitio

Los cambios de Odoo aparecen solos en **≤ 5 minutos** (caché del catálogo) y la tasa en ≤ 10 minutos. Para verlos al instante:

```bash
curl -fsS -X POST -H "Authorization: Bearer $REVALIDATE_SECRET" https://walisuma.bo/api/revalidar/
```

Automatizarlo desde Odoo requiere una acción que envíe la cabecera `Authorization`; la acción estándar «Enviar notificación webhook» no permite cabeceras propias (verificar en la versión instalada), por lo que haría falta un pequeño módulo o un servidor intermedio. Con la caché de 5 minutos no suele ser necesario.

## 7. Solución de problemas

| Síntoma | Causa probable |
|---|---|
| La tienda muestra un error y el registro dice `OdooError 401` | Clave revocada o de otro usuario/base; con `jsonrpc`, `ODOO_LOGIN` incorrecto |
| `OdooError 403` / `AccessError` | Faltan permisos al usuario `web@` (sección 2.4) |
| Productos sin precio | La variante no tiene ítem en la lista USD y la tasa USD no está cargada |
| Faltan productos | No publicados, fuera de `ODOO_CATEGORY_ROOT_ID` o, con `ODOO_TRACK_STOCK=true`, sin stock |
| «No hay tasas USD y BOB en Odoo» | Moneda inactiva o sin tasa (fuera de producción se puede usar `EXCHANGE_RATE_SOURCE=fixed`) |
| El pago responde «no podemos cobrar en bolivianos» y el registro dice `Tipo de cambio de Odoo vencido` | El cron de `walisuma_bcb_rate` no cargó el TCO en más de `EXCHANGE_RATE_MAX_AGE_DAYS` días: revise la alerta en Odoo o cargue la tasa a mano |

## 8. Verificaciones pendientes contra el Odoo real

El Odoo de Walisuma aún no está desplegado (29/12/2026): todo lo anterior está probado solo con el Odoo simulado (`tests/odoo-falso.ts`). Al desplegarlo, y con autorización del propietario, se verifica:

| # | Verificación | Cómo | Riesgo si falla |
|---|---|---|---|
| 1 | Versión, edición y protocolo | *Ajustes → Acerca de*; `json2` con 19 o superior | El cliente usa un transporte que no existe |
| 2 | Moneda de la compañía BOB, USD activa, lista «Web USD» en USD | §2.2 | Precios convertidos dos veces o sin precio |
| 3 | Permisos del usuario `web@`: lectura de `res.currency`, `res.currency.rate`, productos, listas de precios y stock; creación de `res.partner`, `sale.order`, `crm.lead`; `action_confirm`, `message_post` y, para la limpieza, `action_cancel` en `sale.order`; lectura de `res.partner` (el correo, para la tarjeta); lectura de `mail.message` de esas órdenes (también la usa la tarea diaria), y que la nota conserve las marcas `[pago:…]` y `[revisar:…]` | Simulación con `npm run cargar:odoo` (solo lee) y una compra de prueba en staging | `AccessError` en la compra o en la tasa; notas «REVISAR» repetidas. Odoo puede omitir en silencio las notas de órdenes que `web@` no ve: la tarea diaria diría «cero pagos». Antes de activarla, cree una nota `[revisar:` en una orden asignada a otro vendedor y confirme que sale `/fail` |
| 4 | Campos que lee el sitio (`lst_price`, `qty_available`, `public_categ_ids`, `is_published`, `product_template_image_ids`, `inverse_company_rate`, `email_normalized` de `res.partner`) | Consulta `fields_get` con el usuario `web@` | Catálogo vacío o incompleto; sin `email_normalized`, ninguna compra se registra |
| 5 | Carga del catálogo | `npm run cargar:odoo` (simulación) y revisión de advertencias; `--aplicar` solo con autorización | Duplicados o variantes archivadas |
| 6 | Pedido: total de Odoo igual a la cotización web (impuestos incluidos o no) | Compra de prueba; el registro avisa si difieren | Se cobra un monto distinto del mostrado |
| 7 | Stock e imágenes | `ODOO_TRACK_STOCK=true`, `ODOO_EXTRA_IMAGES=true` y revisión visual de la tienda | Se venden productos agotados o faltan fotos |
| 8 | `walisuma_bcb_rate` | Ejecutar el cron a mano y comparar con la tabla del día del BCB | Cobro con una tasa vencida o equivocada |

### 8.1 Guion de comprobación (solo lectura)

`scripts/comprobar-odoo.mts` cubre parte de las filas 3 y 4. **Conectarlo a un Odoo real requiere la autorización de Andres**; hasta ahora solo se probó con el Odoo simulado. Se ejecuta con la clave de `web@`, no con la del administrador, y con las variables del §4:

```bash
node scripts/comprobar-odoo.mts --pedido-de-otro S00012
```

`--pedido-de-otro` es opcional: el número de un pedido asignado a otro vendedor, tomado de la pantalla de Odoo. Así se detecta que Odoo oculte pedidos en silencio. No sirve uno del sitio sin vendedor propio: Odoo lo asigna a `web@`, y el guion lo rechaza.

| Comprueba | Cómo |
|---|---|
| La clave es de un usuario interno, que no administra Ajustes, accesos ni Ventas, y que ve todos los documentos de Ventas | `context_get` y `has_group` |
| Puede crear fichas, pedidos y contactos del formulario, y modificar pedidos (confirmar y anular) | `has_access`: pregunta por el permiso sin usarlo |
| Lee y filtra `email_normalized`, y las fichas con correo lo tienen | `fields_get`, búsqueda y conteo |
| Tiene permiso para modificar (el que exige anular) los pedidos del sitio y de otros vendedores, y lee sus notas | `has_access` sobre hasta 100 pedidos recientes de cada clase, y lectura de sus notas |
| Odoo guardó las notas del sitio en un formato que la limpieza entiende, con las marcas `[pago:` y `[revisar:` | La misma función que usa la limpieza (`lib/odoo/notas.ts`) |

El cliente rechaza, sin llamar a Odoo, todo método que no sea de lectura. El informe lleva cantidades y números de pedido o de ficha, sin nombres ni correos. Termina en 0 solo si todo está bien; **«SIN COMPROBAR» no equivale a «bien»**: con un Odoo sin pedidos, repítalo después de la compra de prueba. La última fila solo llega a «BIEN» cuando hay al menos un QR, un pago confirmado, un cobro con tarjeta y una nota «REVISAR»; hasta entonces enumera lo que falta y el guion termina en 1. Con `jsonrpc`, Odoo registra el acceso del usuario, como con el sitio.

**No demuestra** que `action_confirm`, `action_cancel` o `message_post` funcionen: un módulo instalado puede agregar condiciones, y Odoo no deja anular un pedido bloqueado. Eso se ve en la compra de prueba. Necesita Odoo 18 o superior (`has_access`); en versiones anteriores esas filas quedan sin comprobar.
