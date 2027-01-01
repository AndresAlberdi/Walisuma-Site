# Hosting propio de Walisuma (producción en la cuenta del titular)

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-29 | Versión inicial: modelo de propiedad, IAM, WIF, Firebase Hosting delante de Cloud Run, costos, orden de ejecución y reversión |
| 1.1 | 2026-12-29 | Revisiones de código y de seguridad: D6 (anti-bot y tope de órdenes), operador sin escritura de secretos HMAC, políticas *secure by default*, PAM en lugar de owner, cabeceras en `firebase.json`, reversión con responsables |
| 1.2 | 2026-12-30 | Walisuma ya usa Google Workspace (la organización sale de ahí) y el DNS de `walisuma.bo` está en Cloudflare: registros en «DNS only» y TXT que se conservan |
| 1.3 | 2026-12-30 | Acceso público con `--no-invoker-iam-check` en lugar de una excepción de política (§4.4); Environment `production` ya creado y sus variables (§5); el secreto del webhook lo define el proveedor de pago (§7); Firebase se añade antes del WIF (§9); origen real de la imagen y respuesta de SeguridadGeneral (§2 y §10); bootstrap v1.4 (§12) |
| 1.4 | 2026-12-30 | D6: Cloudflare Turnstile como anti-bot y `TRUSTED_PROXY_HOPS` implementado (§6.3) |
| 1.5 | 2026-12-30 | D6: Turnstile implementado, apagado hasta cargar sus claves y obligatorio en producción (§6.3, §7) |
| 1.6 | 2026-12-30 | Firebase Hosting delante de staging: `infra/firebase/`, `hosting_entrada` y requisitos (§6.2, §9, §10); `mismoOrigen` ya no usa `X-Forwarded-Host` (§6.3); el estándar publicó los puntos del §10 |
| 1.7 | 2026-12-30 | D6: la limpieza de pedidos sin pagar la hace el sitio, no Odoo, y no al vencer el QR (Andres, por botón). §6.2 y §6.3: caché, límite por IP y saltos, medidos en staging detrás de Firebase |
| 1.8 | 2026-12-30 | §10: firebase-tools con lockfile desde el estándar 2.35 |
| 1.9 | 2027-01-01 | §10: firebase-tools 16.0.1, `ci-multicloud.yml` 2.36 |
| 1.10 | 2027-01-01 | Primer pase: dos etapas de `production.url`, riesgo del primer canary, alertas antes de retirar el owner y secretos del Environment (§5, §9); bootstrap v1.6 (§7, §12); quién rota los HMAC (§13) |
| 1.11 | 2027-01-01 | §4.2: alertas de seguridad; §6.3: tope de pedidos implementado y cómo subirlo |

Plan para que walisuma.bo funcione en **infraestructura de Walisuma**, es decir, en su organización de Google Cloud y con su facturación, y no en la cuenta de NovuChat. Complementa a `DESPLIEGUE-GCP.md`, que sigue siendo la guía de comandos. Aquí se fija **dónde** vive cada cosa, **quién** tiene acceso y **en qué orden** se ejecuta.

Nada de producción se ejecutó contra GCP; en staging, solo lo que indican los §6 y §10. La ejecución real la hacen Andres o su sesión local, siguiendo `Prompts/encargo-hosting-walisuma-local.md`, con un botón para cada paso que cree recursos, gaste, toque IAM o toque secretos.

## 1. Decisiones (Andres, 2026-12-29, por botón)

| # | Decisión | Elegido | Consecuencia |
|---|---|---|---|
| D1 | Modelo de propiedad | **Organización de GCP de Walisuma**, la de su **Google Workspace** sobre `walisuma.bo` (confirmado por Andres el 2026-12-30, por medio del frente 5), con **su cuenta de facturación** | Walisuma es el titular. Permite políticas de organización y no depende de una cuenta personal |
| D2 | Staging | **Se muda después de producción** | Primero producción en Walisuma. Cuando esté estable, staging pasa a un segundo proyecto de Walisuma y se apaga `walisuma-site-staging` de NovuChat |
| D3 | Acceso de NovuChat | **Operador con `run.admin`**: grupo con `roles/run.admin`, `roles/logging.viewer` y `roles/monitoring.viewer`. `roles/secretmanager.secretVersionAdder` **solo sobre los secretos de terceros** (clave de Odoo y credenciales del proveedor de pago; ajuste del 2026-12-29 tras la revisión de seguridad) | Opera, revierte tráfico y rota las credenciales de terceros sin leerlas. Sin owner/editor (GCP-02), sin lectura de secretos, sin escritura de los secretos HMAC y sin `actAs` sobre la SA de runtime (§4.3) |
| D4 | Plataforma | **Se mantiene GCP** (Cloud Run en `us-east1`) | El pipeline `ci-multicloud.yml` del estándar no se reescribe |
| D5 | Dominio | **Firebase Hosting delante de Cloud Run** | Andres eligió primero el mapeo de dominios de Cloud Run y cambió a esta opción cuando se confirmó que Google no lo recomienda para producción (§6.1) |
| D6 | Abuso detrás de Firebase | **Desafío anti-bot verificado en el servidor, tope global de órdenes pendientes y limpieza diaria de órdenes sin pagar, hecha por el sitio**, en checkout y QR | Cierra el hallazgo HIGH de la revisión de seguridad (§6.3) sin costo fijo. Es requisito para asignar el dominio |

## 2. Arquitectura objetivo

```mermaid
flowchart LR
  V[Visitante] -->|HTTPS walisuma.bo| FH[Firebase Hosting<br/>CDN + certificado]
  FH -->|rewrite **| CR[Cloud Run walisuma-site<br/>us-east1]
  CR --> SM[Secret Manager]
  CR -->|API| ODOO[Odoo de Walisuma]
  GH[GitHub Actions<br/>tag vX.Y.Z + Environment production] -->|WIF, sin claves| AR[Artifact Registry apps]
  GH -->|deploy por digest| CR
  subgraph ORG[Organización GCP de Walisuma · facturación de Walisuma]
    subgraph P[Proyecto de producción]
      FH
      CR
      SM
      AR
    end
  end
```

| Elemento | Valor | Nota |
|---|---|---|
| Organización | La del Google Workspace de Walisuma sobre `walisuma.bo` (el correo ya funciona con Workspace: MX `smtp.google.com`) | Workspace ya es la identidad: no hace falta dar de alta Cloud Identity Free. **Verificar** que el recurso de organización de GCP exista; aparece cuando un super administrador de Workspace entra por primera vez a la consola de Google Cloud |
| Proyecto de producción | Propuesto: `walisuma-bo-prod` | El ID es global e inmutable, y `walisuma-site` ya existe en la cuenta de NovuChat. Walisuma confirma el ID al crearlo; después se actualiza `production.proyecto` en `.devsecops.yml` en un PR |
| Proyecto de staging (fase 2) | Propuesto: `walisuma-bo-staging` | D2 |
| Región | `us-east1` | Firebase Hosting admite rewrites a Cloud Run en `us-east1` («Serve dynamic content… with Cloud Run», consultado el 2026-12-29) |
| APIs | Cloud Run, Artifact Registry, Secret Manager, IAM, IAM Credentials, STS, Billing Budgets, Firebase Hosting | Las habilita `bootstrap-gcp.sh`, salvo Firebase Hosting, que se activa al añadir Firebase al proyecto |
| Imagen | **Hoy** `ci-multicloud.yml` la publica siempre en el registro de staging (NovuChat), también con un tag, y producción la despliega desde ahí. El diagrama muestra el objetivo: una copia por digest en el registro de Walisuma | Lo resuelve la próxima versión del estándar (§10, punto 6). No se despliega producción antes de tenerla |
| Servicio | `walisuma-site`, 1 vCPU, 512 MiB, concurrencia 80, `min-instances 1`, `max-instances 4` | Producción con Odoo y QR real no guarda estado, así que puede escalar |

## 3. Responsabilidades

| Quién | Qué hace | Con qué identidad |
|---|---|---|
| **Walisuma (administrador de la organización)** | Crea la organización, la cuenta de facturación, el proyecto, el grupo de NovuChat y el registro TXT/A del dominio. Administra por PAM, justo a tiempo y sin `owner` permanente (§4.1) | Cuenta `@walisuma.bo` con 2FA |
| **NovuChat (operador)** | Opera el servicio: registros, métricas, tráfico entre revisiones y rotación de las credenciales de terceros | Grupo `operadores-walisuma@…` (§4.2) |
| **Pipeline (GitHub Actions)** | Construye, escanea, firma y despliega por digest | WIF hacia `deploy-production@` (§5), sin claves |
| **Cloud Run en ejecución** | Lee solo sus secretos | `walisuma-site-run@` sin roles de proyecto (CR-01) |

## 4. IAM de mínimo privilegio

### 4.1 Personas de Walisuma

- **Super administrador de Google Workspace**: dos cuentas de Walisuma con 2FA (titular y suplente). Deben ser cuentas de administración, no de uso diario.
- **Organization Administrator** en la organización, para esas mismas cuentas. Sobre el proyecto de producción **nadie tiene `roles/owner` ni `roles/editor` de forma permanente** (GCP-02).
- **Acceso administrativo por Privileged Access Manager (PAM), justo a tiempo y sin `owner`.** Un *entitlement* con roles predefinidos (`roles/run.admin`, `roles/secretmanager.admin`, `roles/iam.securityAdmin`, `roles/serviceusage.serviceUsageAdmin`, `roles/artifactregistry.admin`, `roles/firebasehosting.admin`) que se solicita con motivo y vence solo. A eso se suma `roles/billing.costsManager` en la cuenta de facturación para el presupuesto. La disponibilidad y el costo de PAM están **(por verificar)** al darlo de alta.
- **El creador del proyecto recibe `roles/owner` de forma automática.** Ese owner se retira después del bootstrap, del WIF, del primer pase y de la tarea diaria (§9, paso 6 ter, «Owner temporal durante el pase»). La comprobación GCP-02 debe incluir lo heredado de la organización: `gcloud projects get-ancestors-iam-policy <proyecto>`, filtrando `owner`, `editor` y `organizationAdmin`.
- **Billing Account Administrator** de la cuenta de facturación: solo Walisuma. NovuChat no ve ni cambia la facturación.

### 4.2 Grupo operador de NovuChat (D3)

Lo concede `bootstrap-gcp.sh --grupo-operadores` y **solo acepta grupos**, nunca usuarios sueltos:

| Rol | Dónde | Para qué |
|---|---|---|
| `roles/run.admin` | Proyecto | Ver y administrar el servicio, y mover el tráfico entre revisiones |
| `roles/logging.viewer` | Proyecto | Diagnóstico |
| `roles/monitoring.viewer` | Proyecto | Métricas y alertas |
| `roles/secretmanager.secretVersionAdder` | Solo `walisuma-odoo-api-key` y, cuando existan, las credenciales del proveedor de pago | Rotar credenciales de terceros sin leer el valor vigente |

- **Los secretos HMAC no son escribibles por el operador** (`walisuma-order-token-secret`, `walisuma-revalidate-secret`), y tampoco el del webhook de pago (`walisuma-payment-webhook-secret`), aunque su valor venga del proveedor (§7). Quien agrega una versión conoce el valor, y con él podría fabricar tokens de cualquier pedido (que exponen el nombre del cliente) o firmar un webhook de «pagado». Los rota Walisuma, con PAM: agrega una versión (`DESPLIEGUE-GCP.md` §10) y despliega de nuevo. El bootstrap **no** rota secretos vigentes.
- El bootstrap v1.6 concede `secretVersionAdder` **solo sobre la clave de Odoo**. Sobre las credenciales del proveedor de pago que prevé D3 no concede nada todavía (pendiente de decisión).
- El grupo lo crea Walisuma en su Google Workspace y le agrega como miembros las cuentas de NovuChat. Hay que permitir **miembros externos** en el grupo **(verificar)** en la consola de administración.
- **Solo Walisuma es *owner* y *manager* del grupo.** NovuChat no puede agregar miembros.
- NovuChat se compromete por escrito a exigir la verificación en dos pasos en su dominio, porque Walisuma no puede imponerla a cuentas externas.
- **Alertas de seguridad** (`infra/gcp/alertas-gcp.sh --pieza seguridad`, después de `alertas`, con sus mismos destinatarios: Walisuma y Andres deben estar en esa lista). Tres políticas sobre los registros de Admin Activity: cambios de permisos, de claves de cuentas de servicio y de proveedores WIF; cambios en Secret Manager; y el borrado del servicio de Cloud Run o un cambio que no hizo la cuenta del pipeline. La anotación `run.googleapis.com/invoker-iam-disabled` viaja en cada cambio del servicio y no se distingue sola: la cubre el tercer aviso, salvo que el cambio lo haga el pipeline. Filtros comprobados el 2027-01-01 contra 30 días de registros de staging: recogen los cambios hechos a mano y ninguno de los 47 despliegues. En ese lapso nadie subió una clave propia, amplió un rol ni reactivó un secreto: esos tres métodos no se han visto en los registros. **Falta aplicarlas y ver llegar un correo.** No avisan al crear un secreto vacío, un servicio nuevo o un job de Cloud Run, ni por permisos puestos en la carpeta o la organización. Son gratuitas hasta que Google cobre por condición (`DESPLIEGUE-GCP.md` §10).
- **Revisión trimestral** de los miembros del grupo, anotada en el inventario de accesos (checklist 05, SEC-01).
- Dar de baja a NovuChat consiste en vaciar el grupo.

### 4.3 Límites y riesgos aceptados de D3

- **Sin `actAs` sobre la SA de runtime.** Según la referencia de roles de Cloud Run (consultada el 2026-12-29), desplegar una revisión exige `iam.serviceAccounts.actAs` sobre la identidad del servicio, y el operador no lo tiene. Por eso solo el pipeline crea revisiones. Que `update-traffic` (volver a una revisión anterior) no exija `actAs` está **(por verificar)** en staging con una cuenta de prueba antes del pase.
- **`run.admin` incluye `run.services.setIamPolicy`.** El operador podría cambiar quién invoca el servicio. El sitio ya es público (`acceso: publico`), así que el riesgo es de disponibilidad (volver a activar la comprobación de IAM con `--invoker-iam-check`, y el sitio respondería 403) y no de exposición. Lo registran los Admin Activity logs, que son gratuitos y siempre están activos.
- La SA de runtime no tiene roles de proyecto. Aunque alguien obtuviera `actAs`, no escalaría a nada más que leer sus secretos (§7).
- `run.admin` también permite `services.delete`. Lo detecta la alerta del §4.2 y lo revierte el pipeline con un nuevo despliegue del último tag. Las variables y los secretos del servicio se restauran volviendo a correr el bootstrap **con las mismas opciones** que la primera vez (§12).

### 4.4 Políticas de organización

Según «Secure by default organizations» (docs.cloud.google.com, consultado el 2026-12-29), las organizaciones creadas desde el 3 de mayo de 2024 **ya traen activadas**, entre otras, `iam.managed.disableServiceAccountKeyCreation`, `iam.automaticIamGrantsForDefaultServiceAccounts`, `iam.allowedPolicyMemberDomains` y `essentialcontacts.managed.allowedContactDomains`. El recurso de organización de Walisuma puede existir desde antes de esa fecha (su Workspace ya funciona): **verificar** con `gcloud org-policies list --organization <ID-ORG>` qué políticas tiene activas. Si alguna de la tabla falta, se activa.

| Política | Qué hacer | Por qué |
|---|---|---|
| `iam.managed.disableServiceAccountKeyCreation` / `iam.disableServiceAccountKeyUpload` | Mantener (la segunda, añadirla) | GCP-03: el estándar usa WIF, sin claves |
| `iam.automaticIamGrantsForDefaultServiceAccounts` | Mantener | GCP-04 |
| `iam.allowedPolicyMemberDomains` | **Mantener, sin excepción.** El bootstrap publica el servicio con `--no-invoker-iam-check`, no con `allUsers` | Esta política impide dar roles a `allUsers`. Google recomienda desactivar la comprobación de IAM del invocador en ese caso («Allowing public (unauthenticated) access», docs.cloud.google.com/run, consultado el 2026-12-30). El sitio queda igual de público y la organización conserva su política. **Verificar** que no bloquee los principales WIF (`principal://…`) |
| `run.managed.requireInvokerIam` | **Propuesta:** activarla en la organización y dejarla sin aplicar **solo** en el proyecto de producción, antes del bootstrap. Ese proyecto no aloja servicios privados. Por omisión no está activa | `iam.allowedPolicyMemberDomains` no controla `--no-invoker-iam-check`: sin esta política, quien tenga `run.admin` en otro proyecto de Walisuma podría publicar un servicio privado. Si se aplicara también en producción, el bootstrap fallaría al publicar el sitio |
| `essentialcontacts.managed.allowedContactDomains` | Mantener; los contactos esenciales son de `walisuma.bo` | — |
| `compute.skipDefaultNetworkCreation` | Añadir | El servicio no usa VPC |
| `gcp.resourceLocations` → `in:us-locations` | Aplicar **después** del bootstrap, y **verificar** antes su efecto en los secretos con replicación automática y en Firebase Hosting | Podría impedir crear los secretos (`--replication-policy=automatic`) |

## 5. Federación WIF de producción

En el proyecto de producción, con `gh` autenticado como titular del repositorio:

```bash
~/seguridadgeneral/03-scripts/setup-oidc-gcp.sh --project walisuma-bo-prod \
  --owner AndresAlberdi --repo Walisuma-Site --ambiente prod --modo A \
  --firebase hosting \
  --sa-runtime walisuma-site-run@walisuma-bo-prod.iam.gserviceaccount.com \
  --secretos walisuma-order-token-secret,walisuma-revalidate-secret,walisuma-odoo-api-key
```

Use el comando que imprime el bootstrap: su lista `--secretos` incluye además los del anti-bot y del pago, si se configuraron.

- **Firebase tiene que estar añadido al proyecto antes** (§9, paso 3 bis): el script consulta y, si falta, crea el sitio de Hosting. Desde el 15/10/2026 los proyectos nuevos no lo traen (02-identidad-federada-oidc.md).

- **Con `--firebase hosting`** (`setup-oidc-gcp.sh` 2.7): concede a `deploy-production@` `roles/firebasehosting.admin`, para publicar la entrada (D5), y `roles/serviceusage.apiKeysViewer`. No concede `firebaserules.admin`, que el sitio no necesita.
- La condición del provider compara los identificadores inmutables del owner y del repositorio, y exige un tag `v*` estable y `environment == 'production'` (02-identidad-federada-oidc.md §1.2). El binding es para los dos `sub` exactos del Environment, nunca el `principalSet` por repositorio.
- El proyecto de producción es exclusivo: un pool, un provider y un repositorio.
- Los valores van así (`setup-oidc-gcp.sh` 2.6): `GCP_WIF_PROVIDER` y `GCP_SA_DEPLOY_PROD` como secretos del **Environment `production`**; `GCP_WIF_PROVIDER_PROD` (secreto) y `GCP_PROJECT_ID_PROD` (variable) en el **repositorio**, para la prueba de identidad negativa (su workflow se adopta en la fase 1). El `GCP_WIF_PROVIDER` del repositorio es el de staging y no se toca.

### Environment `production` en GitHub (prerrequisito de cualquier tag)

**Ya existe** desde el 2026-12-16 (consultado en la API de GitHub el 2026-12-29), sin secretos ni variables:

- Revisor obligatorio: Andres. El modo A es válido porque el repositorio es público.
- Política de despliegue: solo tags `v[0-9]*.[0-9]*.[0-9]*`.

Falta cargar, con botón de Andres (tipos según `ci-multicloud.yml`):

| Nombre | Tipo | Dónde | Valor |
|---|---|---|---|
| `GCP_WIF_PROVIDER` | Secreto | Environment `production` | Provider de producción, que imprime `setup-oidc-gcp.sh` |
| `GCP_SA_DEPLOY_PROD` | Secreto | Environment `production` | `deploy-production@`, idem |
| `GCP_WIF_PROVIDER_STAGING` | Secreto | Environment `production` o repositorio | El mismo valor que el `GCP_WIF_PROVIDER` del repositorio (provider de staging). Lo exige `copiar_imagen` (§10): dentro del Environment, `GCP_WIF_PROVIDER` es el de producción. `GCP_SA_DEPLOY_STAGING` ya es secreto del repositorio y también debe ser visible |
| `CLOUD_RUN_SA_PROD` | Variable | Environment `production` | La imprime el bootstrap |
| `CLOUD_RUN_SECRETS` | Variable | Environment `production` | La imprime el bootstrap. La del repositorio es la de staging; sin una propia del Environment, producción pediría secretos que no existen |

El ID del proyecto va en `.devsecops.yml`, no en el Environment.

## 6. Dominio walisuma.bo

### 6.1 Por qué no el mapeo de dominios de Cloud Run

Según la documentación oficial («Mapping custom domains», consultada el 2026-12-29), el mapeo de dominios de Cloud Run:

- está en *preview* y, «due to latency issues», **«not production-ready… not recommended for production services»**;
- no permite desactivar TLS 1.0 ni TLS 1.1;
- exige `roles/editor` en el proyecto para crearlo o modificarlo, lo que choca con GCP-02.

### 6.2 Firebase Hosting delante de Cloud Run (D5)

La entrada está en `infra/firebase/firebase.json` y la publica el pipeline (`hosting_entrada` en `.devsecops.yml`) después de que Cloud Run queda sano. Nunca se publica a mano.

- **Un solo rewrite**, `**` → servicio `walisuma-site` en `us-east1`. El pipeline rechaza otro servicio u otra región.
- **`infra/firebase/public` solo tiene `404.html`**: los archivos estáticos de Hosting tienen prioridad sobre el rewrite y esconderían rutas del sitio.
- **Sin `trailingSlash`, `cleanUrls` ni `redirects`**: la barra final y las redirecciones de WordPress las resuelve Next.js; dos responsables podrían crear bucles.
- **Cabeceras de seguridad solo para `/404.html`**, el único archivo propio de Hosting (NUB-G07). Firebase sirve además rutas reservadas (`/__/*`), sin estas cabeceras; se revisan con `curl` tras publicar. Lo demás trae las de `next.config.ts`; así no se duplican. Se comprueba con `curl -sI` por ambas direcciones.
- `hosting_entrada` es del componente: **rige también en producción**. Antes del primer tag, el proyecto de producción necesita Firebase, el sitio y `firebasehosting.admin`; si no, Cloud Run queda actualizado y el pipeline termina en rojo.

Hechos verificados en la documentación de Firebase Hosting (consultada el 2026-12-29) y su efecto en el sitio:

| Hecho | Efecto |
|---|---|
| El rewrite nativo **exige ingress `All`** en Cloud Run. Con `internal-and-cloud-load-balancing` responde 403 | CR-02 del estándar ya lo admite con Firebase Hosting (`03-hardening-por-nube.md` 2.11). La URL `*.run.app` queda accesible directamente |
| Tiempo máximo de 60 s por solicitud (504 si se excede) | Coincide con el `--timeout 60` del bootstrap |
| Se eliminan todas las cookies salvo `__session` | El sitio no usa cookies (revisado en `app/`, `lib/` y `components/`), así que no hay efecto |
| El CDN cachea los GET/HEAD según `Cache-Control` y añade `Cookie` y `Authorization` a `Vary` | Si una página de Next.js sale con `s-maxage`, queda en el CDN, y `revalidateTag` no lo purga: precio y stock **visibles** pueden llegar con el retraso de `s-maxage`. El cobro no se ve afectado, porque el precio lo decide el servidor al crear el pedido. Medir las cabeceras en staging y acotar `s-maxage` si hace falta |
| Certificado SSL emitido por Firebase y registros A, AAAA y TXT que muestra el asistente. El TXT debe quedarse | Walisuma carga esos registros en Cloudflare, el DNS de `walisuma.bo` (§11) |
| La caché del CDN es por hostname, ruta y consulta | El HTML sale con `private, no-store` y no se guarda en el CDN (medido en `*.run.app` de staging el 2026-12-30). Los segmentos de precarga de Next.js sí se guardan, con `s-maxage` de un año y sin datos personales. Medido por Firebase el 2026-12-30: tras el despliegue siguiente, la misma URL ya no salió de la caché y trajo el contenido nuevo (una sola comprobación) |

**Cloudflare (DNS de `walisuma.bo`).**
- Los registros que pida Firebase van en modo **«DNS only» (nube gris)**: con el proxy de Cloudflare (nube naranja), Firebase no puede emitir ni renovar el certificado **(verificar** en la documentación vigente de Firebase Hosting**)**, y se agregaría un proxy más a `X-Forwarded-For` (§6.3).
- **No se tocan** los registros MX de Google Workspace, el TXT SPF (`include:_spf.google.com`), el TXT `google-site-verification` ni el TXT de verificación de Meta que se agregará.
- Los registros A del dominio raíz que apuntan hoy al WordPress se **reemplazan** por los de Firebase en la ventana del cambio, no se suman. Para revertir, se anota antes su valor actual.
- Si Cloudflare tiene registros CAA, deben autorizar a las autoridades de certificación que indique Firebase.
- En Cloudflare, el campo *Host* se escribe `@` para `walisuma.bo`, `www` para `www.walisuma.bo` y `_acme-challenge` para el reto del certificado (tabla «Cloudflare» de «Connect a custom domain», firebase.google.com, consultada el 2026-12-29). Esa página no menciona el modo de proxy, de ahí el «verificar» de arriba.

### 6.3 Bloqueante: abuso del checkout detrás de Firebase (D6)

`lib/security/rate-limit.ts` toma por omisión **el último** valor de `X-Forwarded-For` (`TRUSTED_PROXY_HOPS=0`), y `app/api/checkout/route.ts` admite 6 intentos cada 10 minutos por IP. Cada intento crea una orden en Odoo y un QR en el proveedor. Detrás de Firebase Hosting, el límite por IP falla en las dos configuraciones posibles (revisión de seguridad del 2026-12-29, severidad HIGH):

- **Sin saltos de confianza:** el límite cuenta las IP de Firebase, no las de los visitantes. Medido en staging el 2026-12-30: las solicitudes de un solo equipo llegaron desde decenas de IP de Google y no se frenó ninguna de 95, con un cupo de 90. Es decir, casi no frena a quien abusa; y dos visitantes que coincidan en una IP comparten cupo. Medido desde un solo lugar y con poco tráfico.
- **Con un salto de confianza:** quien llama directamente a `*.run.app` (el ingress `All` lo permite) con un `X-Forwarded-For` inventado obtiene un cupo nuevo en cada solicitud: órdenes basura ilimitadas en Odoo y QR en el proveedor.
- La comprobación de mismo origen (`lib/http.ts`) **no frena scripts**: acepta solicitudes sin `Origin`. El token HMAC protege la consulta de una orden, no su creación. Tampoco confía en `X-Forwarded-Host`: **para comprar por la dirección de Firebase, `SITE_URL` debe ser esa dirección**. Si no, el carrito no calcula el total, y el pago, el QR y el formulario de contacto responden 403 «Origen no permitido». Por lo mismo, `www` debe **redirigir** a `walisuma.bo` y no servir el sitio.

Decisión D6: controles que **no dependen de la IP**, en el PR de la fase 1, con pruebas:

1. **Desafío anti-bot verificado en el servidor** en checkout y QR. Proveedor: **Cloudflare Turnstile** (Andres, por botón, 2026-12-30). Su plan gratuito admite uso en producción, verificaciones ilimitadas, 20 widgets y 10 dominios por widget, sin exigir otros servicios de Cloudflare (developers.cloudflare.com/turnstile/plans, consultado el 2026-12-30). Cada token vale 5 minutos y es de un solo uso, aunque dos validaciones casi simultáneas pueden pasar ambas. El token se verifica en la API antes de crear la orden, y la CSP se amplía solo para `https://challenges.cloudflare.com` (`script-src` y `frame-src`). **Implementado** en `lib/security/turnstile.ts`; queda apagado hasta cargar `TURNSTILE_SITE_KEY` y `TURNSTILE_SECRET_KEY`, que en producción son obligatorias. Las huellas de tokens, los cupos por IP y el tope horario de QR ya usan memorias separadas (`lib/security/rate-limit.ts`, PR 60): llenar una no reinicia las otras. Tras cada pase a producción, `GET /api/anti-bot/` debe dar 200 con `siteKey` no nulo: `/health/` no revisa la configuración. Con claves reales falta verificar que funcione en `/pago/pedido/`, que envía `Referrer-Policy: no-referrer`. El secreto del desafío va a Secret Manager. El widget va en las páginas de pago: hay que coordinar con los frentes 1 y 2 (`lib/payments/`, `lib/config.ts`) por medio de la Principal.
2. **Tope global de órdenes pendientes** por ventana de tiempo, en el servidor. **Implementado** en `lib/checkout/servicio.ts` (PR 62): con `MAX_PEDIDOS_PENDIENTES_POR_HORA` pedidos del sitio sin pagar (`draft` o `sent`) creados en los últimos 60 minutos, responde 503 antes de escribir en Odoo o emitir un QR. Por omisión son 40; admite de 1 a 500.
   - El conteo se hace en Odoo, así que vale para todas las instancias. Es aproximado: una ráfaga contra varias instancias puede excederlo. Si no se puede contar, no se crea el pedido.
   - Se libera solo. Los pedidos que ya existen se pueden pagar. **Quien llegue a crear 40 pedidos falsos por hora deja al sitio sin vender**: el tope limita el daño, y Turnstile es lo que lo dificulta.
   - Al alcanzarlo queda el registro `tope_pedidos`, sin datos personales. Donde la pieza `alertas` 1.3 esté aplicada, llega además un correo (`PAGOS-QR.md` §1.1).
   - Subirlo: solo si los pedidos son reales, y se vuelve al valor anterior al terminar la promoción. Se cambia la variable en el servicio de Cloud Run, con botón, y antes se revisa que alcancen los cupos de QR (`MANEJOQR_MAX_QR_POR_HORA`, 40 por instancia, y el de ManejoQRSimple, 60).
3. **Limpieza diaria de las órdenes sin pagar, hecha por el sitio** (Andres, por botón, 2026-12-30; antes decía «en Odoo, cuando vence el QR»). Una vez al día, el sitio consulta al medio de pago y anula solo lo que sigue sin pagar, desde las 6:00, hora de Bolivia, del día siguiente al vencimiento del cobro. Construida y apagada (`LIMPIEZA_PEDIDOS`, `docs/PAGOS-QR.md` §1.3): encenderla lleva su propio botón.
   - Es el último paso de la tarea diaria de conciliación, con **una sola** tarea programada. Si la conciliación falla, ese día no se anula nada.
   - Pago hecho: se confirma. Pago en revisión, error, sin respuesta o proveedor no configurado: no se toca y se cuenta.
   - Antes de anular se relee la orden, y se vuelve a leer después: Odoo no impide anular una que se acaba de confirmar. Nunca se borra una orden.
   - El sitio lo hace, y no Odoo, porque ya sabe consultar el cobro y anular el QR; así Odoo no guarda llaves de pago. Un enlace de tarjeta no se puede anular: ese pedido solo se anula si el proveedor da el cobro por vencido.
4. **`TRUSTED_PROXY_HOPS`** configurable (implementado en `lib/security/rate-limit.ts`; 0 por omisión, que es el comportamiento anterior), para que el límite por IP siga sirviendo como capa adicional detrás de Firebase. **No se pone mayor que 0 hasta tener los puntos 1 y 2**: con saltos, quien llame directamente a `*.run.app` puede inventar la IP, para evadir el límite o para gastar el cupo de otra persona. El número debe ser exactamente el de proxies reales: uno mayor puede permitir falsificar la IP también a través de Firebase.
   **Valor previsto detrás de Firebase: 1, por confirmar.** Medido en staging el 2026-12-30 con 95 consultas y un cupo de 90:

   | | 0 saltos | 1 salto | 2 saltos |
   |---|---|---|---|
   | Por Firebase, con IP inventada o sin ella | ninguna frenada | 5 frenadas | 5 frenadas |
   | Directo a `*.run.app`, con IP inventada | 5 frenadas | ninguna: se evade | ninguna: se evade |

   - **Por qué empatan 1 y 2.** Lo más probable es que Firebase descarte el `X-Forwarded-For` del visitante y envíe solo dos valores: la IP del visitante y la suya. El código, si la cadena es más corta que los saltos pedidos, usa el primer valor (`ipCliente`), que es otra vez la IP del visitante. No se vio la cabecera: es una inferencia.
   - **Por qué 1 y no 2.** Si Firebase empezara a conservar lo que envía el visitante, con 1 se seguiría tomando la IP real y con 2 se tomaría la inventada. Si agregara un proxy intermedio, con 1 el límite perdería precisión, pero nadie podría elegir su IP desde Firebase.
   - **Falta una prueba.** Un segundo visitante por IPv6 tuvo cupo propio, pero eso no descarta que con 1 se tome una IP intermedia que compartan los visitantes IPv4 de una misma zona. Se prueba con 1 salto y un segundo visitante IPv4 desde otra red. Si comparten cupo, 1 no sirve y se vuelve a analizar: no se pasa a 2 sin más.
   - **Por `*.run.app` el límite se evade con 1 y con 2.** Turnstile y el tope global de órdenes siguen siendo requisito, con cualquier valor.
5. **Verificaciones en staging, antes del dominio:**
   - el formato real de `X-Forwarded-For` y de `Host`/`X-Forwarded-Host` detrás de Firebase, con **dos clientes distintos** **y** con una llamada directa a `*.run.app` con un `X-Forwarded-For` falsificado, y con ese mismo valor falsificado enviado **a través de Firebase**;
   - ~~si se puede cerrar `*.run.app`~~: **no, con esta arquitectura** (documentación de Google, 2026-12-30). Firebase Hosting usa esa dirección para llamar al servicio: desactivarla (`--no-default-url`) lo deja sin funcionar (docs.cloud.google.com/run/docs/securing/ingress), y con el ingress restringido el rewrite responde 403 (firebase.google.com/docs/hosting/cloud-run). Cerrarla exige un balanceador de carga externo, que tiene costo fijo. Mientras tanto la protegen los puntos 1 y 2, que no dependen de por dónde se entra.

Rechazar por `Host` no sirve como control: Firebase reenvía con el `Host` de `*.run.app` (así figura en los registros de staging, 2026-12-30), y `X-Forwarded-Host` se puede falsificar.

## 7. Secret Manager en la cuenta de Walisuma

| Secreto | Origen | Quién lo escribe |
|---|---|---|
| `walisuma-order-token-secret`, `walisuma-revalidate-secret` | Aleatorios de 48 bytes que genera el bootstrap. Nadie los ve | El bootstrap, y solo Walisuma para rotarlos, a mano (§4.2) |
| `walisuma-odoo-api-key` | La clave API del Odoo de Walisuma, leída sin eco | El administrador de Walisuma al correr el bootstrap, o NovuChat después con `secretVersionAdder` |
| `walisuma-payment-webhook-secret` | **El proveedor de pago**, no el bootstrap: con ManejoQRSimple debe ser igual a su `CONSUMIDOR_AVISO_SECRETO_<ID>` (PR 31). Un valor aleatorio haría fallar la firma de todos los avisos | Walisuma, al integrar el proveedor (§4.2): con `--manejoqr-url`, el bootstrap lo pide sin eco |
| `walisuma-manejoqr-api-token` (`MANEJOQR_API_TOKEN`) | ManejoQRSimple: su `CONSUMIDOR_TOKEN_<ID>` | Igual que la anterior |
| `walisuma-turnstile-secret-key` (`TURNSTILE_SECRET_KEY`, D6) | Cloudflare, al crear el widget con los dominios del sitio. La clave del sitio (`TURNSTILE_SITE_KEY`) es pública y va como variable. Se cargan juntas: con una sola, la aplicación rechaza la configuración. Un widget para staging y otro para producción, cada uno con su host exacto: nunca `run.app` ni `web.app` a secas, porque un dominio autoriza todos sus subdominios, también los ajenos | Walisuma o NovuChat: con `--turnstile-site-key`, el bootstrap la pide sin eco |
| Credenciales del proveedor de pago (frentes 1 y 2) | Libélula o BISA | Igual que la anterior, cuando esos frentes definan los nombres |

- **Alta de los secretos de terceros** (Turnstile y pago): el bootstrap v1.6 los crea leyendo cada valor sin eco y da `secretAccessor` solo sobre cada uno a `walisuma-site-run@`. Además hay que dárselo a `deploy-production@` (`--secretos` de `setup-oidc-gcp.sh`) y agregar sus líneas a `CLOUD_RUN_SECRETS` del Environment `production`. Sin un proveedor de pago real, la aplicación falla cerrada: rechaza la configuración de producción y no atiende avisos.
- Los secretos **no se copian** desde el proyecto de staging de NovuChat. Producción genera los suyos.
- Recomendado (GCP-06): habilitar los Data Access logs `DATA_READ` de Secret Manager en producción (03-hardening-por-nube.md §1.1).
- El inventario de secretos y accesos (checklist 05, SEC-01) registra quién puede escribir cada secreto.

## 8. Costo mensual estimado (us-east1)

Tarifas oficiales consultadas el 2026-12-29 (las cifras en USD son de las páginas citadas; los totales son cálculo propio con 730 h por mes):

| Concepto | Tarifa (fuente) | Supuesto | USD/mes |
|---|---|---|---|
| Cloud Run, instancia mínima inactiva | CPU inactiva USD 0,0000025/vCPU-s; memoria inactiva USD 0,0000025/GiB-s (cloud.google.com/run/pricing, Tier 1, facturación por solicitud) | 1 vCPU + 0,5 GiB × 2.628.000 s | ≈ 9,86 |
| Cloud Run, uso activo | USD 0,000024/vCPU-s; USD 0,0000025/GiB-s; USD 0,40 por millón de solicitudes. Nivel gratuito: 180.000 vCPU-s, 360.000 GiB-s y 2 M de solicitudes | Tráfico de una tienda pequeña, dentro del nivel gratuito | 0 – 2 |
| Secret Manager | USD 0,06 por versión activa al mes; gratis 6 versiones y 10.000 accesos (cloud.google.com/secret-manager/pricing) | 3 a 6 secretos | 0 – 0,36 |
| Artifact Registry | ≈ USD 0,10/GiB-mes; gratis 0,5 GiB (cloud.google.com/artifact-registry/pricing) | 30 versiones de unos 0,2 GiB **(verificar el tamaño real)** | ≈ 0,5 – 0,6 |
| Firebase Hosting | Almacenamiento gratis hasta 10 GB, luego USD 0,026/GB; transferencia gratis hasta 10 GB/mes, luego USD 0,15/GB (firebase.google.com/docs/hosting/usage-quotas-pricing) | 10–20 GB de transferencia, con fotos WebP | 0 – 1,5 |
| Salida de Cloud Run hacia Firebase | **(verificar)** en la tarifa de red de Cloud Run | — | por verificar |
| Cloud Logging | Nivel gratuito por proyecto **(verificar)** | Registros sin datos personales | 0 |
| **Total estimado** | | | **≈ 11 – 15** |

- Sin `min-instances` (con arranques en frío de 1 a 3 s), el total baja a ≈ USD 1 – 5.
- Presupuesto recomendado: **USD 50/mes** con alertas al 50, 90 y 100 % y por previsión (GCP-07). Lo crea el bootstrap con `--presupuesto 50`.
- La comparación descartada: un balanceador global cuesta USD 0,025 por hora por regla de reenvío (≈ USD 18,25/mes) más procesamiento de datos (cloud.google.com/vpc/network-pricing).
- Staging en Walisuma (fase 2) escala a cero: ≈ USD 0 – 1.
- Los cobros del proveedor de pago son aparte (frentes 1 y 2). El desafío anti-bot (D6, Turnstile) tiene costo 0 en su plan gratuito.
- Los montos del presupuesto se expresan en la moneda de la cuenta de facturación: el bootstrap usa USD, así que la cuenta debe estar en USD (§11).

## 9. Orden de ejecución

| Fase | Paso | Quién | Botón |
|---|---|---|---|
| 0 | Checklist del cliente (§11) entregado | Walisuma | — |
| 1 | PR (o PR por frente): D6 completo y `TRUSTED_PROXY_HOPS` con sus pruebas (§6.3), con revisión de seguridad. `hosting_entrada` y `infra/firebase/` ya están en el repositorio. `probar-identidad-negativa.yml` del estándar ya está en el repositorio, sin horario; se corre después del paso 4 («Prueba de identidad negativa», abajo) | Sesión del sitio, coordinada por la Principal | Fusión |
| 1 bis | `run.managed.requireInvokerIam`: activarla en la organización y dejarla sin aplicar en el proyecto de producción (§4.4). Ya no hace falta una excepción de `iam.allowedPolicyMemberDomains` | Administrador de Walisuma | Sí (política) |
| 2 | `bootstrap-gcp.sh --ambiente production --simular` (§12) y revisión del plan | Administrador de Walisuma (con Andres) | — |
| 3 | `bootstrap-gcp.sh` aplicado | Administrador de Walisuma | Sí |
| 3 bis | Añadir Firebase al proyecto (§5) | Administrador de Walisuma | Sí |
| 4 | `setup-oidc-gcp.sh --ambiente prod --modo A --firebase hosting` | Andres o su sesión local | Sí (IAM) |
| 4 bis | Medir que la imagen provisional responde 200 en `/health/` (abajo, «Primer canary») | Sesión local | — |
| 4 ter | Fijar y correr en verde `probar-identidad-negativa.yml` (abajo) | Sesión del sitio | Sí |
| 5 | Environment `production` (ya existe con revisor): cargar los secretos y variables del §5 | Andres o su sesión local | Sí |
| 5 bis | PR de `.devsecops.yml` con tres cambios: `production.proyecto` (el ID real), `production.url` (**etapa 1**, la dirección `*.run.app`, abajo) y `production.copiar_imagen: true` (§10) | Sesión del sitio | Fusión |
| 5 ter | Con `alertas-gcp.sh`, las piezas `alertas`, `seguridad` (§4.2) y `vigilante`, en ese orden (`DESPLIEGUE-GCP.md` §10). No necesitan el sitio desplegado. Los dos controles de Healthchecks.io quedan en pausa hasta el paso 6 bis: sin la tarea darían falsa alarma | Administrador de Walisuma (con Andres) | Sí, cada pieza |
| 6 | Pase (`/pase-a-produccion`): acta, tag `vX.Y.Z` y aprobación del Environment | Andres | Sí (producción) |
| 6 bis | Pieza `tarea` de `alertas-gcp.sh` (exige su ruta ya desplegada) y reactivar los controles de Healthchecks.io. Con el owner temporal todavía activo | Administrador de Walisuma (con Andres) | Sí |
| 6 ter | PAM (§4.1), **retiro del owner temporal** y verificación de GCP-02 con la herencia incluida | Administrador de Walisuma | Sí (IAM) |
| 7 | Firebase Hosting: la entrada se publica **en el mismo pase del paso 6**. Aquí se comprueba que la reescritura llega al servicio con `--no-invoker-iam-check`, y que el ajuste sigue tras otro despliegue, en `walisuma-bo-prod.web.app` | Sesión local | — |
| 7 bis | `SITE_URL=https://walisuma.bo` en el servicio, **antes** del DNS, con sus comprobaciones (abajo). Quién tiene `actAs` se decide antes del paso 8 | Por decidir | Sí |
| 8 | Dominio (solo con D6 en producción y verificado): TTL a 300 s un día antes; agregar en Firebase Hosting `walisuma.bo` y `www`, este último **como redirección** a `walisuma.bo` (§6.3); cargar los TXT y A del asistente; esperar el certificado | Walisuma (DNS) y Andres | Sí |
| 8 bis | **Etapa 2**: PR de `.devsecops.yml` con `production.url: https://walisuma.bo`, solo cuando `https://walisuma.bo/health/` ya responde este sitio | Sesión del sitio | Fusión |
| 9 | Search Console: enviar `https://walisuma.bo/sitemap.xml` | Walisuma | — |
| 10 | Fase 2 (D2): staging en `walisuma-bo-staging`, WIF de staging, variables, y apagado y borrado de `walisuma-site-staging` y del proyecto `walisuma-site` de NovuChat | Andres | Sí, en cada paso |

Requisitos del relevo que siguen vigentes: el proveedor de QR real (la tarjeta no lo sustituye: `PAYMENT_PROVIDER` no la admite) y el Odoo real conectados antes del paso 6. La aplicación rechaza el pago simulado en producción.

### Prueba de identidad negativa

`.github/workflows/probar-identidad-negativa.yml` comprueba que un job sin Environment no obtiene la identidad de producción. Después del paso 4 y **antes del primer tag**:

1. Fijar en el workflow `PROYECTO_PROD_ESPERADO` y `HUELLA_PROVIDER_PROD` (hoy dicen `REEMPLAZAR` y dan rojo).
2. Confirmar el secreto de **repositorio** `GCP_WIF_PROVIDER_PROD` (§5).
3. Lanzarlo a mano sobre `main` y que termine en verde.
4. Después, volver a poner el horario semanal del estándar (`schedule`, `cron: '23 7 * * 1'`).

### Owner temporal durante el pase

Entre los pasos 3 y 6 ter, la cuenta del administrador de Walisuma que creó el proyecto conserva el `roles/owner` automático, y sigue activo **durante el pase**. Es una desviación de GCP-02 y de NUB-G02 (checklist 05):

- **De quién:** esa sola cuenta.
- **Plazo máximo propuesto:** hasta el mismo día del pase, con una fecha tope que se fija al pedir la aceptación: si el pase se atrasa, el owner se retira igual.
- **Se retira igual** si el pase se revierte o si la pieza `tarea` falla; lo que quede pendiente se hace después con acceso temporal (la lista de roles del §4.1 no alcanza para todo, y hay que completarla).
- **Se registra en el acta** del pase, frente a NUB-G02, con la cuenta y las fechas.
- **Aceptar este riesgo es una decisión de Andres, con botón. Todavía no está aceptado.**

### Dos etapas de `production.url`

El canary del pipeline y la verificación posterior consultan `production.url` + `/health/`. Hoy `.devsecops.yml` dice `https://walisuma.bo`, que sigue siendo el WordPress y responde 404: con más de 2 fallos el canary devuelve el tráfico a la revisión anterior y el pase termina antes de publicar Firebase Hosting. La dirección `web.app` tampoco sirve la primera vez, porque Hosting se publica después del canary.

1. **Etapa 1 (paso 5 bis), antes del primer tag:** la dirección `*.run.app` que imprime el bootstrap al terminar. El bootstrap se corre sin `--site-url`, así que `SITE_URL` queda en esa misma dirección; el widget de Turnstile debe autorizar ese host exacto.
   - En esta etapa, la dirección `*.run.app` **ya cobra dinero de verdad** y es **rastreable** por buscadores (`robots.txt` de producción lo permite). No se difunde.
   - Comprar por `web.app` daría 403 «Origen no permitido» (§6.3).
2. **Etapa 2 (paso 8 bis), solo después del DNS:** `https://walisuma.bo` en `.devsecops.yml` (rige desde el siguiente tag).

### `SITE_URL` antes del DNS (paso 7 bis)

Si `SITE_URL` se cambia después del DNS, entre uno y otro cambio comprar en `walisuma.bo` daría 403: Firebase reenvía con el `Host` de `*.run.app`, y `mismoOrigen` (`lib/http.ts`) compara el origen con ese `Host` y con `SITE_URL`. Se deduce del código; **no está medido**. La propuesta es poner `SITE_URL=https://walisuma.bo` **antes** del DNS, con el widget de Turnstile autorizando `walisuma.bo` además del host `*.run.app`, y comprobar:

- **Compra por `*.run.app`:** debe seguir funcionando, porque su origen coincide con el `Host` (deducido; se prueba).
- **Tarjeta:** el aviso y el retorno se arman con `SITE_URL` (`PAGOS-TARJETA.md`) y, hasta el DNS, irían al WordPress. Si está encendida, se comprueba el retorno y se decide si se apaga durante ese lapso.
- **No repetir después el bootstrap sin `--site-url https://walisuma.bo`:** devolvería `SITE_URL` a `*.run.app` y comprar en `walisuma.bo` daría 403 (§12).
- **Enlaces que salen de `SITE_URL`:** `sitemap.xml` y `robots.txt` apuntarán a `walisuma.bo`.

**Pendiente de decisión, antes del paso 8:** cambiar `SITE_URL` crea una revisión, y eso exige `actAs` sobre la SA de runtime (§4.3). La lista de roles de PAM del §4.1 no lo incluye: hay que resolver quién lo hace y con qué permiso.

### Primer canary (riesgo NO verificado)

En el primer pase, la revisión anterior es la imagen provisional `hello` que dejó el bootstrap, y el canary reparte 10 % a la nueva y 90 % a esa. **No está verificado que `hello` responda 200 en `/health/`.** Si no responde, fallarán casi todas las 12 comprobaciones, el tráfico volverá a `hello` y no se publicará Hosting. Se mide en el paso 4 bis, sin escribir nada:

```bash
curl -s -o /dev/null -w '%{http_code}\n' <dirección run.app>/health/
```

Si no da 200, no se crea el tag hasta decidir cómo se hace el primer pase.

## 10. Avisos a SeguridadGeneral

1. CR-02 indica `internal-and-cloud-load-balancing` «detrás de un balanceador o de Firebase Hosting». La documentación de Firebase Hosting (2026-12-29) indica que los rewrites nativos exigen ingress `All`: hay que corregir el control o documentar la excepción.
2. `03-hardening-por-nube.md` debería mencionar que el mapeo de dominios de Cloud Run no está recomendado para producción (§6.1).
3. Las organizaciones *secure by default* bloquean `allUsers`: el estándar no menciona cómo publicar un Cloud Run en ellas (§4.4).
4. `setup-oidc-gcp.sh`: una opción para conceder solo `firebasehosting.admin`, sin `firebaserules.admin`, a proyectos sin Firestore ni Storage.
5. CR-02 frente a Firebase Hosting: en el acta, el ingress `All` se registra como desviación justificada (NUB-G08).
6. `ci-multicloud.yml` publica la imagen de producción en el registro de staging, que aquí es de otra organización.
7. `ci-multicloud.yml` solo publica Hosting para componentes `firebase`; falta una forma de poner Hosting delante de un componente `cloudrun`.

**Respuesta de SeguridadGeneral (2026-12-30, por medio de la Principal; aún sin publicar ni medir en GCP).** Aceptó los avisos:

- Puntos 1 a 3: confirmados. Para el 3, Google recomienda `--no-invoker-iam-check`, ya aplicado en el §4.4 y en el bootstrap v1.4.
- Punto 4: `setup-oidc-gcp.sh` 2.7 tendrá `--firebase todo|hosting|ninguno`; corresponde `hosting`.
- Punto 6: `ambientes.production.copiar_imagen: true`, que exige `production.repositorio` y el secreto `GCP_WIF_PROVIDER_STAGING`. Copia la imagen y su firma por digest, sin permisos entre organizaciones.
- Punto 7: `hosting_entrada: { ruta: ./ }` en el componente `cloudrun`. No se declara un componente `firebase` ficticio ni se publica la entrada a mano.

**Publicado el 2026-12-30** en el estándar (`427fde1`) y adoptado aquí: `ci-multicloud.yml` 2.33 y `setup-oidc-gcp.sh` 2.7. `hosting_entrada` ya está declarada, con `ruta: ./infra/firebase/`. Desde la 2.35 (`b163da2`), firebase-tools se instala con el lockfile de `.github/herramientas-node/`, que se copia junto con el workflow; hoy rige la 2.36 (`fc4eee3`), con firebase-tools 16.0.1 (`DESPLIEGUE-GCP.md` §7). `copiar_imagen` espera el proyecto de producción.

### Activación en staging

El proyecto `walisuma-site-staging` ya tiene Firebase, las API, el sitio y facturación (consultado el 2026-12-30). Orden, con un botón de Andres para cada paso:

1. Conceder `roles/firebasehosting.admin` a `deploy-staging@walisuma-site-staging.iam.gserviceaccount.com`. **Antes de fusionar** el PR que activa `hosting_entrada`; si no, `desplegar-staging` termina en rojo y no corre el DAST, aunque Cloud Run queda en la versión nueva y `*.run.app` sigue funcionando.
2. Fusionar ese PR: publica `https://walisuma-site-staging.web.app`. Hasta el paso 3 se puede navegar, pero no calcular el carrito, comprar ni enviar el formulario de contacto (§6.3).
3. Cambiar `SITE_URL` y `TRUSTED_PROXY_HOPS` solo durante la medición (§6.3, punto 5), y volver a los valores anteriores. Es una excepción temporal a la regla de no subir los saltos (§6.3, punto 4), admisible porque staging usa catálogo semilla y pago simulado.

Para dejar de usarlo: PR que quite `hosting_entrada`, `infra/firebase/` y las pruebas de la entrada en `tests/firebase-entrada.test.ts` (conservando el cambio de `mismoOrigen` y sus pruebas), `firebase hosting:disable --project walisuma-site-staging`, borrar el canal `previa` si existe (`firebase hosting:channel:delete previa --project walisuma-site-staging`) y retirar el rol.

## 11. Checklist para Walisuma (en este orden)

1. **Dominio y DNS:** la zona de `walisuma.bo` está en **Cloudflare**, según la consulta pública del frente 5 del 2026-12-30 (no verificado por este frente), y la administra una persona de Walisuma. Ella crea los registros que pida Firebase. El WordPress actual sigue encendido hasta confirmar el cambio.
2. **Google Workspace:** dos cuentas de super administrador con 2FA (titular y suplente). Deben ser cuentas de administración, no de uso diario.
3. **Organización de GCP:** un super administrador entra a la consola de Google Cloud con su cuenta de Workspace, confirma que aparece la organización `walisuma.bo` y asigna Organization Administrator a esas dos cuentas.
4. **Cuenta de facturación:** a nombre de Walisuma, con medio de pago y **en USD** (el presupuesto se crea en USD). Entregar a Andres su ID (no es secreto, pero tampoco va al repositorio público).
5. **Proyecto de producción:** crearlo **cuanto antes** dentro de la organización (ID propuesto: `walisuma-bo-prod`; como el ID es público aquí, un tercero podría reservarlo, y entonces el bootstrap lo rechazaría por la comprobación de titularidad), vincularlo a la cuenta de facturación y entregar el ID.
6. **Grupo `operadores-walisuma@walisuma.bo`:** crearlo con miembros externos permitidos, con Walisuma como único *owner* y *manager*, y agregar las cuentas de NovuChat que indique Andres. NovuChat entrega por escrito su compromiso de exigir la verificación en dos pasos.
7. **Alertas:** las de presupuesto llegan por omisión a los administradores de facturación, así que hay que confirmar quiénes son. Además, los correos de Walisuma para las alertas de seguridad del §4.2 y para los contactos esenciales.
8. **Odoo:** usuario de integración con clave API, id de la lista de precios en USD e id del producto de servicio «Envío» (`INTEGRACION-ODOO.md`), para que el administrador la cargue sin eco en el paso 3.
9. **Ventana para el cambio de DNS:** fecha y hora de bajo tráfico, con el TTL bajado un día antes.

## 12. Bootstrap de producción (`infra/gcp/bootstrap-gcp.sh` v1.6)

```bash
infra/gcp/bootstrap-gcp.sh --project walisuma-bo-prod --ambiente production \
  --organizacion <ID-ORG> --cuenta-facturacion <XXXXXX-XXXXXX-XXXXXX> --presupuesto 50 \
  --grupo-operadores operadores-walisuma@walisuma.bo \
  --con-odoo --odoo-shipping-product-id <ID-ENVÍO> --min-instancias 1 \
  --odoo-published-field is_published --odoo-company-id <ID-COMPAÑÍA> --odoo-extra-images \
  --turnstile-site-key <CLAVE-DEL-SITIO> --manejoqr-url <URL-MANEJOQRSIMPLE> --simular
```

Novedades de la v1.6:

- `--odoo-protocol json2|jsonrpc` (omisión `json2`), `--odoo-login` (obligatorio con `jsonrpc`), `--odoo-company-id`, `--odoo-published-field` y `--odoo-extra-images`. Todas exigen `--con-odoo`.
- En producción, `--odoo-published-field` es obligatorio (`is_published` con `website_sale`): sin él, el sitio vendería productos no publicados. En un Odoo sin `website_sale` (`INTEGRACION-ODOO.md` §1) se indica `--sin-campo-publicado`, y el catálogo se acota de otra forma. En staging solo avisa.
- Sin `--odoo-company-id` (la tasa de cambio puede ser la de otra compañía) o sin `--odoo-extra-images` (sin galería), avisa sin detenerse.
- `--turnstile-site-key` y `--manejoqr-url` piden sin eco, en este orden y después de la clave de Odoo, la clave secreta de Turnstile, el token de ManejoQRSimple y el secreto de avisos. Un secreto vigente no se pide ni se rota. En producción se rechazan las claves de prueba de Turnstile.
- Las dos son opcionales: el servicio se puede crear antes de tener las claves, y el aviso final dice qué falta para vender. El aviso cuenta las opciones de la ejecución y lo que ya tenga el servicio, del que lee solo los nombres de las variables; en simulación, o si no puede leerlos, es condicional.
- `gcloud` corre sin preguntas (`CLOUDSDK_CORE_DISABLE_PROMPTS=1`).
- En staging, con `--manejoqr-url` y un `walisuma-payment-webhook-secret` que ya tiene valor, se detiene: ese valor pudo generarlo el script. Tras cargar el del proveedor, se repite con `--webhook-del-proveedor-cargado`.

**Al repetirlo sobre un servicio existente**, se dan las mismas opciones que antes: sin `--site-url`, `SITE_URL` vuelve a la dirección `*.run.app`; sin `--odoo-protocol`, el protocolo vuelve a `json2`; y la lista `CLOUD_RUN_SECRETS` que imprime solo incluye los secretos de esa ejecución, así que no se reemplaza la de GitHub por una más corta.

Novedades de la v1.4, solo en producción (staging no cambia), con las mismas pruebas simuladas:

- Publica el servicio con `--no-invoker-iam-check`, al crearlo y al actualizarlo, en lugar de dar acceso a `allUsers` (§4.4).
- Exige `--odoo-shipping-product-id`: sin él, la aplicación rechaza todo pedido con envío pagado. `--odoo-track-stock` es opcional y oculta lo agotado.
- No genera `PAYMENT_WEBHOOK_SECRET` (§7) ni deja una tasa fija (`EXCHANGE_RATE_USD_BOB`).
- Indica que `CLOUD_RUN_SA_PROD` y `CLOUD_RUN_SECRETS` van en el Environment `production`.

Novedades de la v1.3, probadas con el gcloud simulado (`tests/bootstrap-gcp.test.ts`):

- En producción, `--organizacion`, `--cuenta-facturacion` y `--presupuesto` son obligatorios.
- **Antes de escribir nada**, comprueba que el proyecto cuelga de esa organización (`projects get-ancestors`) y factura a esa cuenta con la facturación activa. Así se evita aprovisionar producción en la cuenta del proveedor por error.
- Crea el presupuesto una sola vez y no cambia el monto de uno existente.
- Concede los roles del §4.2 al grupo operador: `secretVersionAdder` solo sobre la clave de Odoo, nunca sobre los secretos HMAC. Solo acepta grupos (normaliza a minúsculas) y nunca concede owner, editor ni `secretAccessor`.
- Consulta y crea el presupuesto con `--billing-project`, que la API de presupuestos exige con credenciales de usuario.
- Sin `--si` y sin terminal, termina con un mensaje en lugar de quedarse esperando la confirmación.
- El siguiente paso que imprime ya incluye `--ambiente prod --modo A`, que `setup-oidc-gcp.sh` exige, y `--firebase hosting` en los dos ambientes.

## 13. Reversión

| Qué falla | Cómo se revierte | Quién |
|---|---|---|
| Una versión nueva | `gcloud run services update-traffic walisuma-site --to-revisions <anterior>=100 --region us-east1 --project walisuma-bo-prod` (06-rollback-e-incidentes.md). Si la verificación del §4.3 muestra que exige `actAs`, la reversión la hace el pipeline, desplegando el tag anterior | Operador (NovuChat) o pipeline |
| Firebase Hosting (configuración) | `firebase hosting:rollback` o la versión anterior desde la consola. Requiere `firebasehosting.admin`, que el operador no tiene | Walisuma con PAM, o el pipeline |
| Un secreto alterado | `gcloud secrets versions disable <nueva>` y `enable <anterior>`, y una revisión nueva desde el pipeline para que las instancias lo vuelvan a leer. Si fue un secreto HMAC, Walisuma lo rota a mano (§4.2): el bootstrap no rota | Walisuma con PAM |
| El dominio | Restaurar los registros DNS anteriores, que apuntan al WordPress encendido. Con TTL de 300 s, la propagación tarda minutos | Walisuma (DNS) |
| El bootstrap a medias | Es idempotente: se repite. No rota secretos vigentes ni reemplaza la imagen de un servicio existente | Administrador de Walisuma |
| Toda la mudanza | Staging en NovuChat sigue intacto hasta la fase 2, y el DNS no cambia hasta el paso 8. Antes de ese paso, revertir es no publicar el dominio | Andres |
| Salida de NovuChat como operador | Walisuma vacía el grupo operador, retira el Environment o el WIF si cambia de proveedor, y rota todos los secretos | Walisuma |
