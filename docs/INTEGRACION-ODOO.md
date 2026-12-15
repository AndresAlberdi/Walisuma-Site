# Integración con Odoo

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: configuración de Odoo, usuario técnico, carga del catálogo y conexión del sitio |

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

1. *Contabilidad/Facturación → Configuración → Monedas:* active **USD** y **BOB**. La moneda de la compañía suele ser BOB.
2. Cargue la tasa del día de USD (manual o con el servicio automático de tasas). El sitio calcula BOB por USD como `rate(BOB) / rate(USD)`; con `EXCHANGE_RATE_SOURCE=fixed` usa `EXCHANGE_RATE_USD_BOB` (6,96 por defecto).
3. *Ventas → Configuración → Ajustes:* active **Listas de precios**.
4. Cree la lista **«Web USD»** en moneda USD. Anote su id (URL del registro): es `ODOO_PRICELIST_ID`.

Precio de cada variante en el sitio, en orden:
1. Ítem de la lista USD con precio fijo para la variante.
2. Ítem de la lista USD con precio fijo para la plantilla.
3. Precio de venta (`lst_price`) convertido a USD con la tasa de Odoo.

Solo cuentan los ítems vigentes (fechas) con cantidad mínima ≤ 1.

### 2.3 Producto de envío (opcional)

Cree un producto de tipo **servicio** «Envío» y anote su id en `ODOO_SHIPPING_PRODUCT_ID`: el costo de envío elegido se agrega como línea del pedido con su precio. ⚠️ Es **obligatorio si algún método de envío tiene costo** (`SHIPPING_METHODS`; por defecto La Paz $5 y nacional $15): sin él, el pedido con envío pagado se rechaza. El recojo en tienda ($0) solo se anota en la nota del pedido.

### 2.4 Usuarios técnicos y claves API

Se usan **dos** usuarios, con permisos distintos:

| Usuario | Uso | Permisos | Vida de la clave |
|---|---|---|---|
| `web@walisuma.bo` (sitio) | Lo usa el sitio en producción | Ventas: *Usuario: todos los documentos*; CRM: *Usuario*; Inventario: *Usuario* (lectura de stock). Sin acceso a Ajustes ni Contabilidad | Larga, en Secret Manager; rotación periódica |
| Su usuario administrador | Carga inicial del catálogo (sección 3) | Administrador (crea identificadores externos `ir.model.data`, que requieren *Ajustes*) | Temporal: revóquela al terminar |

Para crear la clave: inicie sesión con el usuario → *Mis preferencias → Seguridad de la cuenta → Nueva clave API*. Odoo la muestra **una sola vez**.

> 🔒 No pegue la clave en chats, correos ni tickets. Para la nube va directo a Secret Manager (`infra/gcp/bootstrap-gcp.sh --con-odoo` la pide sin eco). Para uso local, en `.env.local` (excluido de git).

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
| Compra | `res.partner` | Busca por correo (sin distinguir mayúsculas); si no existe, lo crea con nombre, correo, teléfono y dirección |
| Compra | `sale.order` (borrador) | Lista «Web USD», líneas por variante (Odoo aplica el precio de la lista), línea de envío, `origin = walisuma.bo` y nota con entrega, dirección y notas del cliente. La referencia que ve el cliente es el número del pedido de Odoo (p. ej. `S00012`) |
| QR emitido | `sale.order` | `reference = <proveedor>:<transacción>` y nota con monto en BOB y tasa |
| Pago confirmado | `sale.order` | `action_confirm` + nota con monto cobrado y fecha (idempotente) |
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
| «No hay tasas USD y BOB en Odoo» | Moneda inactiva o sin tasa; o use `EXCHANGE_RATE_SOURCE=fixed` |
