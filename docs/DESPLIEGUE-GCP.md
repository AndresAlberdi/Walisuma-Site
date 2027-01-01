# Despliegue en Google Cloud (Cloud Run)

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-15 | Versión inicial: proyectos, bootstrap, federación WIF, pipeline del estándar y dominio |
| 1.1 | 2026-12-29 | Producción pasa a la organización y la facturación de Walisuma, con Firebase Hosting delante (`HOSTING-WALISUMA.md`) |
| 1.2 | 2026-12-30 | Producción: producto de envío obligatorio, acceso público sin `allUsers` y `CLOUD_RUN_SECRETS` propia del Environment |
| 1.3 | 2026-12-30 | Firebase Hosting delante de staging: rol necesario (§5) |
| 1.4 | 2026-12-30 | §10: script de alertas de pagos y tarea diaria |
| 1.5 | 2026-12-30 | §10: avisos que se pueden perder justo después de aplicar las alertas y cómo buscar registros por texto |
| 1.6 | 2027-01-01 | Bootstrap v1.6 en producción (anti-bot y pago), `--firebase hosting`, secretos del Environment y orden de las alertas (§6, §8, §10) |
| 1.7 | 2027-01-01 | §7: firebase-tools 16.0.1, el aviso de permisos que no se atiende y cómo volver a la versión anterior |

Guía paso a paso para la cuenta del propietario. Los comandos se ejecutan en **Cloud Shell** (ya trae `gcloud`, `gh`, `git`, `openssl`), autenticado como el administrador del proyecto. Los pasos marcados con ⚠️ requieren una decisión.

## 0. Modelo de despliegue (estándar DevSecOps v2)

```mermaid
flowchart LR
  PR[Pull request] -->|calidad, seguridad| M[main]
  M -->|imagen escaneada, firmada| ST[staging<br/>Cloud Run]
  M -->|tag vX.Y.Z + aprobación| PRD[producción<br/>Cloud Run]
```

- El pipeline es `ci-multicloud.yml` del estándar (stack `node-cloudrun`): lint con tipos, pruebas con cobertura ≥ 70 %, Semgrep/Gitleaks/Trivy, imagen escaneada **antes** de publicarse, firmada con cosign y desplegada por digest.
- GitHub se autentica en GCP por **federación de identidad (WIF)**: no existen claves JSON de cuentas de servicio.
- El pipeline solo fija `APP_ENV` y `APP_VERSION` en cada despliegue; el resto de la configuración vive en el servicio (la crea `infra/gcp/bootstrap-gcp.sh`) y se conserva entre despliegues.

## 1. Decisiones previas ⚠️

| # | Decisión | Recomendación | Por qué |
|---|---|---|---|
| 1 | Proyectos | **Dos**: `walisuma-site-staging` y, para producción, un proyecto nuevo en la **organización de Walisuma** (decidido el 2026-12-29; reemplaza al proyecto «Walisuma-Site» de NovuChat; ver `HOSTING-WALISUMA.md`) | El estándar exige que el proyecto de producción sea exclusivo: la condición WIF es una por proyecto y la de producción es más estricta (solo tags `v*` del repositorio) |
| 2 | Región | **`us-east1`** (decidido el 2026-12-15) | Menor latencia desde Bolivia que `us-central1` y admite asignación de dominio de Cloud Run (verificar la lista vigente); las regiones de Sudamérica son más cercanas pero más caras y sin asignación de dominio |
| 3 | Dominio | **Firebase Hosting delante de Cloud Run** (decidido el 2026-12-29) | El mapeo de dominios de Cloud Run sigue en *preview* y Google no lo recomienda para producción (`HOSTING-WALISUMA.md` §6) |
| 4 | Producción | Solo cuando Odoo y el proveedor de QR estén listos | La aplicación rechaza el pago simulado en producción (falla cerrado) |

## 2. Preparar Cloud Shell

```bash
gcloud auth list
gcloud config set account <su-cuenta>
gh auth login        # el script del estándar lee los identificadores del repositorio con gh
git clone https://github.com/AndresAlberdi/Walisuma-Site.git
git clone https://github.com/AndresAlberdi/seguridadgeneral.git
```

## 3. Proyectos y facturación

Si los proyectos no existen (el ID es global y no se puede cambiar después):

```bash
gcloud projects create walisuma-site-staging --name "Walisuma Site (staging)"
gcloud billing accounts list
gcloud billing projects link walisuma-site-staging --billing-account <ID-DE-FACTURACIÓN>
```

Repita para producción cuando corresponda. Si ya existe el proyecto «Walisuma-Site», confirme su ID real con `gcloud projects list` (el nombre visible puede diferir del ID).

## 4. Infraestructura de la aplicación (staging)

Primero en simulación (no escribe nada):

```bash
cd ~/Walisuma-Site
infra/gcp/bootstrap-gcp.sh --project walisuma-site-staging --ambiente staging --simular
```

Revise el plan y aplíquelo (pide escribir `SI`):

```bash
infra/gcp/bootstrap-gcp.sh --project walisuma-site-staging --ambiente staging
```

Crea: APIs, Artifact Registry `apps` con etiquetas inmutables y limpieza (AR-01..03), la SA de runtime `walisuma-site-run` sin roles de proyecto (CR-01), los secretos `walisuma-order-token-secret`, `walisuma-payment-webhook-secret` y `walisuma-revalidate-secret` con valores aleatorios que **nadie ve** (CR-04), y el servicio `walisuma-site` con una imagen provisional, 1 instancia como máximo (el estado simulado vive en memoria) y acceso público. Al final imprime las variables para GitHub y el comando del paso 5. Es idempotente: puede repetirse.

## 5. Federación WIF y SA de despliegue

Con el comando que imprimió el paso anterior (script del estándar):

```bash
~/seguridadgeneral/03-scripts/setup-oidc-gcp.sh --project walisuma-site-staging \
  --owner AndresAlberdi --repo Walisuma-Site --ambiente staging --firebase hosting \
  --sa-runtime walisuma-site-run@walisuma-site-staging.iam.gserviceaccount.com \
  --secretos walisuma-order-token-secret,walisuma-payment-webhook-secret,walisuma-revalidate-secret
```

Al final ofrece cargar los secretos de GitHub (`GCP_WIF_PROVIDER`, `GCP_SA_DEPLOY_STAGING`).

> ℹ️ **Firebase Hosting delante de staging:** `.devsecops.yml` declara `hosting_entrada`, así que `deploy-staging@` necesita además `roles/firebasehosting.admin`: lo concede `--firebase hosting` (`setup-oidc-gcp.sh` 2.7 o posterior), con Firebase ya añadido al proyecto. Orden y reversión en `HOSTING-WALISUMA.md` §10, «Activación en staging».

## 6. Variables y secretos de GitHub

*Repositorio → Settings → Secrets and variables → Actions.*

> ⚠️ La tabla vale para staging. Los valores de **producción** (`GCP_WIF_PROVIDER`, `GCP_SA_DEPLOY_PROD`, `CLOUD_RUN_SA_PROD` y `CLOUD_RUN_SECRETS`) van en el **Environment `production`**, según `HOSTING-WALISUMA.md` §5, junto con `GCP_WIF_PROVIDER_STAGING` (secreto; Environment o repositorio). No sobrescriba el `GCP_WIF_PROVIDER` del repositorio: es el de staging.

| Tipo | Nombre | Valor |
|---|---|---|
| Secreto | `GCP_WIF_PROVIDER` | Lo imprime `setup-oidc-gcp.sh` |
| Secreto | `GCP_SA_DEPLOY_STAGING` / `GCP_SA_DEPLOY_PROD` | Idem |
| Variable | `GCP_REGION` | `us-east1` |
| Variable | `ARTIFACT_REGISTRY_REPO` | `apps` |
| Variable | `CLOUD_RUN_SA_STAGING` / `CLOUD_RUN_SA_PROD` | `walisuma-site-run@<proyecto>.iam.gserviceaccount.com` |
| Variable | `CLOUD_RUN_SECRETS` | Una línea por secreto, p. ej. `ORDER_TOKEN_SECRET=walisuma-order-token-secret:latest`. La del repositorio es la de staging; producción lleva la suya en el **Environment `production`**, con `ODOO_API_KEY=walisuma-odoo-api-key:latest` y sin `PAYMENT_WEBHOOK_SECRET` hasta integrar el proveedor de pago |
| Variable | `HEALTH_PATH` | `/health/` (con barra final: el sitio conserva las URL de WordPress) |
| Variable | `NODE_VERSION` | `22` |

## 7. Primer despliegue y verificación

Un push (o la fusión de un PR) a `main` despliega staging. Verifique:

```bash
URL=$(gcloud run services describe walisuma-site --region us-east1 --project walisuma-site-staging --format 'value(status.url)')
curl -fsS "$URL/health/"
curl -sI "$URL/" | grep -iE 'strict-transport|content-security'
curl -fsS "$URL/robots.txt"      # Disallow: /api/; en staging la exclusión la da la cabecera
curl -fsSI "$URL/" | grep -i x-robots-tag   # en staging: noindex; en producción, nada
curl -s -o /dev/null -w "%{http_code}\n" "$URL/portfolio-item/no-existe/"   # 404
```

Prueba funcional: tienda → producto → carrito → pago → QR → «Simular pago aprobado» (solo existe fuera de producción).

Controles del estándar:

```bash
gcloud run services describe walisuma-site --region us-east1 --project walisuma-site-staging \
  --format 'value(spec.template.spec.serviceAccountName,spec.template.spec.containers[0].image,spec.template.metadata.annotations."autoscaling.knative.dev/maxScale")'
# CR-01: walisuma-site-run@…   CR-05: imagen con @sha256:   CR-08: maxScale presente
gcloud artifacts repositories describe apps --location us-east1 --project walisuma-site-staging \
  --format 'value(dockerConfig.immutableTags)'   # AR-02: True
```

### firebase-tools 16: aviso esperado y vuelta atrás

Desde `ci-multicloud.yml` 2.36, Firebase Hosting se publica con firebase-tools 16.0.1. Exige Node 22 o posterior (`NODE_VERSION`). `deploy.sh` no publica Hosting en este repositorio: lo hace solo el pipeline.

**Aviso esperado.** En el registro del paso de Hosting puede salir:

```text
Unable to check whether firebasehosting.googleapis.com is enabled on project <proyecto>. Grant the caller the roles/serviceusage.serviceUsageConsumer role to check API enablement, …
```

**No se concede `roles/serviceusage.serviceUsageConsumer`** ni ningún otro rol que sugiera el aviso. La cuenta de despliegue no puede consultar si la API está habilitada, pero no lo necesita para publicar: el aviso no corta el comando, y el rol ampliaría sus permisos sin necesidad. Si el paso falla, la causa es otro error del registro. Tampoco se define `GOOGLE_CLOUD_QUOTA_PROJECT`, que obliga a usar ese permiso. Fuente: SeguridadGeneral, `02-pipelines/README.md` §8.2.

Sin verificar en un despliegue real: el primero con la 16.0.1 va a staging y se revisa su registro antes de crear un tag de producción.

**Volver a la 2.35 (firebase-tools 15.28.1).** PR que revierta el commit de este cambio completo: el workflow, `deploy.sh` y los dos archivos de `.github/herramientas-node/` van juntos, porque el pipeline se detiene si las versiones no coinciden.

- **La versión publicada en Hosting no cambia al revertir.** Sigue en línea hasta que el despliegue que dispara la fusión publique otra en staging, con el mismo contenido de `infra/firebase/`. Producción no cambia hasta el siguiente tag.
- **Si lo que falla es lo publicado**, se recupera aparte y con el botón de Andres: `firebase hosting:clone <sitio>:previa <sitio>:live --project <proyecto>`. `previa` guarda la versión anterior al último despliegue y caduca 30 días después de crearse el canal, aunque se haya desplegado después: compruebe que existe antes de contar con ella. Si el registro dice «Sin copia previa», no se actualizó. Conviene hacerlo antes de fusionar la reversión, porque ese despliegue vuelve a escribir `previa`.
- **No vuelve solo:** la revisión de Cloud Run (§10, «Volver a una revisión»); la aceptación de los 22 avisos HIGH de la 15.28.1, que Andres tiene que dar de nuevo (`ARQUITECTURA.md` §5), y su fila en el registro de vencimientos de SeguridadGeneral, si ya se retiró.
- **Al revertir, en el mismo PR:** el revert restaura en `ARQUITECTURA.md` §5 la aceptación anterior, que ya no rige: sustitúyala por la nueva de Andres. Conserve esta sección y las líneas `*-debug.log` de `.gitignore`.

## 8. Producción ⚠️

Requisitos: Odoo productivo con el catálogo cargado (`INTEGRACION-ODOO.md`), proveedor de QR integrado (`PAGOS-QR.md`) y Environment `production` en GitHub con revisores (ya existe; faltan sus secretos y variables, `HOSTING-WALISUMA.md` §5).

El proyecto, la organización, la facturación y el acceso del operador se definen en `HOSTING-WALISUMA.md` (§§ 1, 4 y 12):

```bash
infra/gcp/bootstrap-gcp.sh --project walisuma-bo-prod --ambiente production \
  --organizacion <ID-ORG> --cuenta-facturacion <XXXXXX-XXXXXX-XXXXXX> --presupuesto 50 \
  --grupo-operadores operadores-walisuma@walisuma.bo \
  --con-odoo --odoo-shipping-product-id <ID-ENVÍO> --min-instancias 1 \
  --odoo-published-field is_published --odoo-company-id <ID-COMPAÑÍA> --odoo-extra-images \
  --turnstile-site-key <CLAVE-DEL-SITIO> --manejoqr-url <URL-MANEJOQRSIMPLE> --simular
```

`--con-odoo` pide la URL, la base y la lista USD, y la clave API **sin eco** (va directo a Secret Manager). `--odoo-shipping-product-id` es obligatorio (`INTEGRACION-ODOO.md`), y también `--odoo-published-field` (o `--sin-campo-publicado` en un Odoo sin `website_sale`). El servicio se publica con `--no-invoker-iam-check`, sin `allUsers`. `--min-instancias 1` evita arranques en frío (CR-07, con costo de una instancia inactiva: verificar tarifa). `--turnstile-site-key` y `--manejoqr-url` configuran el anti-bot y el cobro, sin los cuales no se vende. El primer pase usa la dirección `*.run.app` como `production.url`, no `walisuma.bo` (`HOSTING-WALISUMA.md` §9). Después: añadir Firebase al proyecto, `setup-oidc-gcp.sh --ambiente prod --modo A --firebase hosting …` y el pase con la skill `pase-a-produccion` (el tag `vX.Y.Z` lo crea Claude solo con el «sí» explícito de Andres, según `CLAUDE.md`).

## 9. Dominio walisuma.bo ⚠️

> **Reemplazado (2026-12-29):** el dominio se publica con Firebase Hosting delante de Cloud Run (`HOSTING-WALISUMA.md` §6 y §9, pasos 7 y 8). Los pasos de abajo, con el mapeo de dominios de Cloud Run, quedan solo como referencia: Google no lo recomienda para producción. El TTL, la reversión por DNS y el envío del sitemap siguen valiendo.

Paso de mayor impacto: cambia a dónde apunta el sitio público. Hágalo en un horario de bajo tráfico.

1. Verifique la propiedad del dominio en Search Console con la cuenta del proyecto: `gcloud domains verify walisuma.bo`.
2. Cree las asignaciones:
   ```bash
   gcloud beta run domain-mappings create --service walisuma-site --domain walisuma.bo --region us-east1 --project walisuma-site
   gcloud beta run domain-mappings create --service walisuma-site --domain www.walisuma.bo --region us-east1 --project walisuma-site
   ```
3. Los registros DNS que debe crear (A/AAAA para el dominio raíz, CNAME `ghs.googlehosted.com.` para `www`) los muestra `gcloud beta run domain-mappings describe --domain walisuma.bo …`. Cárguelos donde se administra la zona de `walisuma.bo`.
4. Antes del cambio, baje el TTL de los registros actuales a 300 s con un día de anticipación; el certificado administrado se emite tras la propagación (de minutos a horas).
5. Rollback: restaurar los registros DNS anteriores (el WordPress debe seguir encendido hasta confirmar el cambio).

Las URL del sitio nuevo son las mismas que las de WordPress (`/product/<slug>/`, `/product-category/<slug>/`, `/tienda/`, …) y las rutas antiguas de WooCommerce redirigen con 308 (`/shop/`, `/cart/`, `/checkout/`, `/?s=`), por lo que el posicionamiento se conserva. Tras el cambio, envíe `https://walisuma.bo/sitemap.xml` en Search Console.

> ℹ️ **Despliegue manual con `./deploy.sh staging`:** desde la versión 2.5 del estándar, el script despliega con `gcloud run deploy --update-env-vars APP_ENV=staging`, que **conserva** las demás variables del servicio (`COMMERCE_PROVIDER`, `ODOO_*`, `SITE_URL`…). Las versiones anteriores usaban `--set-env-vars` y las borraban: si alguna vez desplegó con una de ellas, vuelva a ejecutar `infra/gcp/bootstrap-gcp.sh` para restaurarlas. El camino normal sigue siendo el pipeline.

## 10. Operación

### Alertas de pagos y tarea diaria

`infra/gcp/alertas-gcp.sh` las configura por piezas, en este orden, y **solo simula** si no se indica `--aplicar`. Cada pieza se aplica con su propio botón de Andres.

En producción, `alertas`, `seguridad` y `vigilante` se aplican antes del primer pase, con los controles de Healthchecks.io en pausa hasta aplicar `tarea`, que va después del pase; las cuatro, **antes** de retirar el owner (`HOSTING-WALISUMA.md` §9, pasos 5 ter, 6 bis y 6 ter).

| Pieza | Qué crea | Antes hace falta |
|---|---|---|
| `alertas` | Canales de correo, una métrica y cinco políticas (una avisa que el sitio llegó al tope de pedidos) sobre los registros `ERROR` con el campo `alerta` | Que el sitio escriba ese campo |
| `seguridad` | Tres políticas sobre los registros de auditoría: permisos, secretos, y borrado o cambio del servicio fuera del pipeline (`HOSTING-WALISUMA.md` §4.2). Avisan a los correos de `alertas` | `alertas`. Para deshacer `alertas` se deshace antes `seguridad` |
| `vigilante` | Política y canal hacia Healthchecks.io solo para la prueba semanal, sin datos de pagos, y el secreto `walisuma-vigilante-url` | La cuenta de Healthchecks.io con dos controles, y que la tarea diaria del sitio ya emita `prueba_semanal`: sin ella, el control semanal da falsa alarma |
| `tarea` | Cuenta `tarea-diaria@` sin roles, variables del servicio y tarea de Cloud Scheduler a las 06:30 de La Paz | Que la ruta `/api/tareas/diaria/` esté desplegada: si no rechaza con 401 una llamada sin token, no se programa |

- Los correos y las direcciones de aviso se leen de archivos **fuera del repositorio**, que es público, y no se muestran.
- Quien tenga `monitoring.viewer`, como el grupo de operadores, puede ver los correos y la dirección semanal. Si alguien deja el grupo, se cambian con `--pieza vigilante --renovar`.
- `--deshacer` retira cada pieza, en orden inverso. El script reconoce lo suyo por una etiqueta o por la descripción, y se detiene si encuentra un recurso ajeno con el mismo nombre. La excepción son las variables del servicio (`TAREAS_AUDIENCIA`, `TAREAS_CUENTA`, `VIGILANTE_URL`): se reconocen solo por el nombre. El secreto se conserva.
- Cada correo muestra su gravedad: **CRITICAL** si hay un pago sin aplicar, un cambio de permisos o un cambio del servicio; **ERROR** si hay un cobro por verificar, avisos de pago que fallan o un cambio de secretos; **WARNING** si se alcanzó el tope de pedidos. Son los tres niveles de la API de Cloud Monitoring (consultado el 2027-01-01) y no cambian cuándo se avisa. El correo de la prueba de los lunes sale como CRITICAL, porque recorre la misma política que un pago real.
- `--project` y `--ambiente` deben coincidir con `.devsecops.yml`.
- Con `seguridad` aplicada, también avisan los cambios legítimos hechos a mano o con estos scripts (bootstrap, `deploy.sh`, volver a una revisión, rotar un secreto, las piezas `vigilante` y `tarea`). Volver a aplicar `alertas` actualiza además sus tres políticas, con los mismos destinatarios.
- Después de `--renovar`, el sitio usa la dirección diaria nueva al publicar otra revisión; entonces se deshabilita la versión anterior del secreto.
- **Después de aplicar `alertas`, los avisos de pagos pueden perderse durante unos minutos.** En staging, un pago por revisar no avisó 1 min 43 s después de actualizar la política, recién creada, y otro sí a los 7 minutos (2026-12-30; no se sabe si lo causa crearla o actualizarla). El registro queda; solo falta el correo. En producción, `alertas` se aplica antes de abrir la venta y no se repite sin motivo: para revisar basta la simulación. Si se repite, 10 minutos después se buscan los registros de ese lapso y se atienden a mano: `gcloud logging read 'severity=ERROR AND jsonPayload.alerta:*' --project <proyecto> --freshness 30m`. `vigilante` no toca esas políticas; se espera lo mismo antes de probar la prueba semanal.
- Al buscar registros por texto, no indicar el campo: si solo llevan mensaje y severidad, Cloud Run los guarda en `textPayload` y no en `jsonPayload.message`.
- Google cobrará las políticas de alerta **no antes del 1/9/2027**: USD 0,35 al mes por condición (cloud.google.com/products/observability/pricing, consultado el 2026-12-30).

| Tarea | Cómo |
|---|---|
| Ver registros | `gcloud run services logs read walisuma-site --region us-east1 --project <proyecto> --limit 100` |
| Rotar un secreto | `openssl rand -base64 48 \| tr -d '\n' \| gcloud secrets versions add <secreto> --data-file=- --project <proyecto>` y desplegar de nuevo (o `gcloud run services update … --update-secrets`) |
| Refrescar el catálogo ya | `POST /api/revalidar/` con `Authorization: Bearer <REVALIDATE_SECRET>` (`INTEGRACION-ODOO.md` §6) |
| Volver a una revisión | `gcloud run services update-traffic walisuma-site --to-revisions <revisión>=100 …` |
