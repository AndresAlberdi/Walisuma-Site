# walisuma.bo

Sitio de exposición y venta en línea de **Walisuma** («Lo mejor de Bolivia»): réplica del diseño, contenido y URL del WordPress original, con compra y **cobro por QR en bolivianos**, conectado al **Odoo** de Walisuma por su API y desplegado en **Google Cloud Run**.

| | |
|---|---|
| Interfaz | Next.js 16 (App Router, Cache Components), React 19, Tailwind CSS 4, TypeScript |
| Datos comerciales | Odoo (JSON-2 o JSON-RPC) — o catálogo semilla importado de walisuma.bo mientras Odoo no esté listo |
| Pagos | QR interoperable en BOB; proveedor por definir (hoy: simulado) |
| Infraestructura | Cloud Run + Artifact Registry + Secret Manager; CI/CD con el estándar DevSecOps v2 |

## Documentación

| Documento | Contenido |
|---|---|
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Componentes, flujo de compra, caché, seguridad y decisiones |
| [docs/INTEGRACION-ODOO.md](docs/INTEGRACION-ODOO.md) | Preparar Odoo, usuario técnico, cargar el catálogo y conectar el sitio |
| [docs/DESPLIEGUE-GCP.md](docs/DESPLIEGUE-GCP.md) | Proyectos, bootstrap, federación WIF, pipeline y dominio walisuma.bo |
| [docs/PAGOS-QR.md](docs/PAGOS-QR.md) | Contrato del proveedor de QR, modo simulado e integración del proveedor real |

## Desarrollo local

Requisitos: Node.js 22.18 o superior (el script de carga a Odoo usa el type stripping nativo).

```bash
npm ci
cp .env.example .env.local     # sin cambios funciona con catálogo semilla y pago simulado
npm run dev                    # http://localhost:3000
```

| Comando | Qué hace |
|---|---|
| `npm run dev` / `npm run build` / `npm start` | Desarrollo, compilación de producción, servidor de producción |
| `npm run lint` | Tipos de rutas (`next typegen`), ESLint y TypeScript |
| `npm test -- --run --coverage` | Pruebas (Vitest) con cobertura; mínimo 70 % de líneas |
| `npm run importar:woocommerce` | Vuelve a importar catálogo y medios desde walisuma.bo (`data/seed/`, `public/media/`) |
| `npm run cargar:odoo [-- --aplicar]` | Carga el catálogo semilla en Odoo (simulación por defecto) |

Contenedor (el mismo que usa el pipeline):

```bash
docker build -t walisuma-site .
docker run --rm -p 8080:8080 -e APP_ENV=local walisuma-site    # http://localhost:8080/health/
```

## Estructura

```
app/            páginas (mismas URL que WordPress) y API (app/api/**)
components/     interfaz: cabecera, bloques, producto, carrito y pago
lib/commerce/   dominio y proveedor de comercio (semilla u Odoo)
lib/odoo/       cliente, mapeo, proveedor y carga del catálogo
lib/payments/   contrato del proveedor de QR y proveedor simulado
lib/checkout/   caso de uso de compra
lib/security/   token de pedido y límite de solicitudes
data/seed/      catálogo importado de walisuma.bo
infra/gcp/      bootstrap de la infraestructura en GCP
scripts/        importación desde WooCommerce y carga en Odoo
tests/          pruebas unitarias y de integración (Odoo simulado)
```

## Observaciones del sitio original

Detectadas al importar walisuma.bo (2026-12-15) y conservadas o corregidas según se indica:

- Las variantes 7536 («Guantes Lita») y 7568 («Bufanda Telar Premium») tienen precio 0: aparecen como no disponibles y no se cargan a Odoo.
- La política de cambios dice «XXX días»: el plazo quedó sin publicar hasta que Walisuma lo defina (`lib/content/sitio.ts`, `POLITICA.plazoDias`).
- Errata «Caludio» en la dirección: corregida a «Claudio».
- Algunas imágenes de producto son de baja resolución en el origen (p. ej. 172×240 px).
- Los enlaces del carrusel de inicio apuntaban a walisuma.org: ahora apuntan a las páginas del propio sitio.
