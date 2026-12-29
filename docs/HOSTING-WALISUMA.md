# Hosting propio de Walisuma (producción en la cuenta del titular)

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-29 | Versión inicial: modelo de propiedad, IAM, WIF, Firebase Hosting delante de Cloud Run, costos, orden de ejecución y reversión |

Plan para que walisuma.bo funcione en **infraestructura de Walisuma**, es decir, en su organización de Google Cloud y con su facturación, y no en la cuenta de NovuChat. Complementa a `DESPLIEGUE-GCP.md`, que sigue siendo la guía de comandos. Aquí se fija **dónde** vive cada cosa, **quién** tiene acceso y **en qué orden** se ejecuta.

Nada de este documento se ejecutó contra GCP. La ejecución real la hacen Andres o su sesión local, siguiendo `Prompts/encargo-hosting-walisuma-local.md`, con un botón para cada paso que cree recursos, gaste, toque IAM o toque secretos.

## 1. Decisiones (Andres, 2026-12-29, por botón)

| # | Decisión | Elegido | Consecuencia |
|---|---|---|---|
| D1 | Modelo de propiedad | **Organización de GCP de Walisuma** (Cloud Identity Free sobre `walisuma.bo`) con **su cuenta de facturación** | Walisuma es el titular. Permite políticas de organización y no depende de una cuenta personal |
| D2 | Staging | **Se muda después de producción** | Primero producción en Walisuma. Cuando esté estable, staging pasa a un segundo proyecto de Walisuma y se apaga `walisuma-site-staging` de NovuChat |
| D3 | Acceso de NovuChat | **Operador con `run.admin`**: grupo con `roles/run.admin`, `roles/logging.viewer`, `roles/monitoring.viewer` y `roles/secretmanager.secretVersionAdder` sobre cada secreto del servicio | Opera, revierte tráfico y rota secretos sin leerlos. Sin owner/editor (GCP-02), sin lectura de secretos y sin `actAs` sobre la SA de runtime (§4.3) |
| D4 | Plataforma | **Se mantiene GCP** (Cloud Run en `us-east1`) | El pipeline `ci-multicloud.yml` del estándar no se reescribe |
| D5 | Dominio | **Firebase Hosting delante de Cloud Run** | Andres eligió primero el mapeo de dominios de Cloud Run y cambió a esta opción cuando se confirmó que Google no lo recomienda para producción (§6.1) |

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
| Organización | La de Walisuma, creada con Cloud Identity Free sobre `walisuma.bo` | Edición gratuita, según la documentación de Cloud Identity («Editions», consultada el 2026-12-29). Que la alta cree el recurso de organización de GCP **(verificar)** al darla de alta |
| Proyecto de producción | Propuesto: `walisuma-bo-prod` | El ID es global e inmutable, y `walisuma-site` ya existe en la cuenta de NovuChat. Walisuma confirma el ID al crearlo; después se actualiza `production.proyecto` en `.devsecops.yml` en un PR |
| Proyecto de staging (fase 2) | Propuesto: `walisuma-bo-staging` | D2 |
| Región | `us-east1` | Firebase Hosting admite rewrites a Cloud Run en `us-east1` («Serve dynamic content… with Cloud Run», consultado el 2026-12-29) |
| APIs | Cloud Run, Artifact Registry, Secret Manager, IAM, IAM Credentials, STS, Billing Budgets, Firebase Hosting | Las habilita `bootstrap-gcp.sh`, salvo Firebase Hosting, que se activa al añadir Firebase al proyecto |
| Servicio | `walisuma-site`, 1 vCPU, 512 MiB, concurrencia 80, `min-instances 1`, `max-instances 4` | Producción con Odoo y QR real no guarda estado, así que puede escalar |

## 3. Responsabilidades

| Quién | Qué hace | Con qué identidad |
|---|---|---|
| **Walisuma (administrador de la organización)** | Crea la organización, la cuenta de facturación, el proyecto, el grupo de NovuChat y el registro TXT/A del dominio. Es el único con `owner`, y solo de forma temporal (§4.1) | Cuenta `@walisuma.bo` con 2FA |
| **NovuChat (operador)** | Opera el servicio: registros, métricas, tráfico entre revisiones y rotación de secretos | Grupo `operadores-walisuma@…` (§4.2) |
| **Pipeline (GitHub Actions)** | Construye, escanea, firma y despliega por digest | WIF hacia `deploy-production@` (§5), sin claves |
| **Cloud Run en ejecución** | Lee solo sus secretos | `walisuma-site-run@` sin roles de proyecto (CR-01) |

## 4. IAM de mínimo privilegio

### 4.1 Personas de Walisuma

- **Super administrador de Cloud Identity**: dos cuentas de Walisuma con 2FA (titular y suplente). Deben ser cuentas de administración, no de uso diario.
- **Organization Administrator** en la organización, para esas mismas cuentas. Sobre el proyecto de producción **nadie tiene `roles/owner` ni `roles/editor` de forma permanente** (GCP-02). Cuando hace falta, el administrador se concede `owner` por un plazo, con una condición IAM de vencimiento, y lo retira al terminar. Ese es el procedimiento del §8.
- **Billing Account Administrator** de la cuenta de facturación: solo Walisuma. NovuChat no ve ni cambia la facturación.

### 4.2 Grupo operador de NovuChat (D3)

Lo concede `bootstrap-gcp.sh --grupo-operadores` y **solo acepta grupos**, nunca usuarios sueltos:

| Rol | Dónde | Para qué |
|---|---|---|
| `roles/run.admin` | Proyecto | Ver y administrar el servicio, y mover el tráfico entre revisiones |
| `roles/logging.viewer` | Proyecto | Diagnóstico |
| `roles/monitoring.viewer` | Proyecto | Métricas y alertas |
| `roles/secretmanager.secretVersionAdder` | Cada secreto del servicio | Rotar sin poder leer el valor vigente |

El grupo lo crea Walisuma en su Cloud Identity y le agrega como miembros las cuentas de NovuChat. Para eso hay que permitir **miembros externos** en el grupo **(verificar)** en la consola de administración de Walisuma. Dar de baja a NovuChat consiste en vaciar el grupo.

### 4.3 Límites y riesgos aceptados de D3

- **Sin `actAs` sobre la SA de runtime.** Según la referencia de roles de Cloud Run (consultada el 2026-12-29), desplegar una revisión exige `iam.serviceAccounts.actAs` sobre la identidad del servicio, y el operador no lo tiene. Por eso solo el pipeline crea revisiones. Que `update-traffic` (volver a una revisión anterior) no exija `actAs` está **(por verificar)** en staging con una cuenta de prueba antes del pase.
- **`run.admin` incluye `run.services.setIamPolicy`.** El operador podría cambiar quién invoca el servicio. El sitio ya es público (`acceso: publico`), así que el riesgo es de disponibilidad (quitar `allUsers`) y no de exposición. Lo registran los Admin Activity logs, que son gratuitos y siempre están activos.
- La SA de runtime no tiene roles de proyecto. Aunque alguien obtuviera `actAs`, no escalaría a nada más que leer los cuatro secretos.

### 4.4 Políticas de organización recomendadas

| Política | Efecto |
|---|---|
| `iam.disableServiceAccountKeyCreation` | Prohíbe las claves JSON (GCP-03). El estándar usa WIF |
| `iam.automaticIamGrantsForDefaultServiceAccounts` | Evita que la SA de Compute por defecto reciba `editor` (GCP-04) |
| `gcp.resourceLocations` → `in:us-locations` | Recursos solo en EE. UU. **(verificar)** que no bloquee los recursos globales de Firebase Hosting |
| `iam.allowedPolicyMemberDomains` | **No se activa**: impediría agregar al grupo las cuentas de NovuChat, que están en otro dominio |

## 5. Federación WIF de producción

En el proyecto de producción, con `gh` autenticado como titular del repositorio:

```bash
~/seguridadgeneral/03-scripts/setup-oidc-gcp.sh --project walisuma-bo-prod \
  --owner AndresAlberdi --repo Walisuma-Site --ambiente prod --modo A \
  --sa-runtime walisuma-site-run@walisuma-bo-prod.iam.gserviceaccount.com \
  --secretos walisuma-order-token-secret,walisuma-payment-webhook-secret,walisuma-revalidate-secret,walisuma-odoo-api-key
```

- **Sin `--sin-firebase`**: la SA `deploy-production@` necesita los roles de Firebase Hosting para publicar `firebase.json` (D5).
- La condición del provider compara los identificadores inmutables del owner y del repositorio, y exige un tag `v*` estable y `environment == 'production'` (02-identidad-federada-oidc.md §1.2). El binding es para los dos `sub` exactos del Environment, nunca el `principalSet` por repositorio.
- El proyecto de producción es exclusivo: un pool, un provider y un repositorio.
- Imprime `GCP_WIF_PROVIDER_PROD` y `GCP_SA_DEPLOY_PROD`, que se cargan en el **Environment `production`** y no en el repositorio.

### Environment `production` en GitHub (prerrequisito de cualquier tag)

- Revisor obligatorio: Andres. El modo A es válido porque el repositorio es público.
- Política de despliegue: solo tags `v*`.
- Variables propias del Environment: `CLOUD_RUN_SA_PROD` y, cuando el proyecto de Walisuma tenga otro ID, el proyecto (`.devsecops.yml`).
- Lo crea Andres por botón. El relevo exige que exista antes de cualquier tag.

## 6. Dominio walisuma.bo

### 6.1 Por qué no el mapeo de dominios de Cloud Run

Según la documentación oficial («Mapping custom domains», consultada el 2026-12-29), el mapeo de dominios de Cloud Run:

- está en *preview* y, «due to latency issues», **«not production-ready… not recommended for production services»**;
- no permite desactivar TLS 1.0 ni TLS 1.1;
- exige `roles/editor` en el proyecto para crearlo o modificarlo, lo que choca con GCP-02.

### 6.2 Firebase Hosting delante de Cloud Run (D5)

`firebase.json` en la raíz del repositorio (se añade en el PR de la fase 1, §9):

```json
{
  "hosting": {
    "public": "infra/firebase/public",
    "cleanUrls": false,
    "trailingSlash": true,
    "rewrites": [{ "source": "**", "run": { "serviceId": "walisuma-site", "region": "us-east1" } }]
  }
}
```

Hechos verificados en la documentación de Firebase Hosting (consultada el 2026-12-29) y su efecto en el sitio:

| Hecho | Efecto |
|---|---|
| El rewrite nativo **exige ingress `All`** en Cloud Run. Con `internal-and-cloud-load-balancing` responde 403 | Contradice CR-02 del estándar, que pide ese ingress detrás de Firebase Hosting: hay que avisar a SeguridadGeneral (§10). La URL `*.run.app` queda accesible directamente |
| Tiempo máximo de 60 s por solicitud (504 si se excede) | Coincide con el `--timeout 60` del bootstrap |
| Se eliminan todas las cookies salvo `__session` | El sitio no usa cookies (revisado en `app/`, `lib/` y `components/`), así que no hay efecto |
| El CDN cachea los GET/HEAD según `Cache-Control` y añade `Cookie` y `Authorization` a `Vary` | Las páginas ISR de Next.js con `s-maxage` quedan en el CDN, y `revalidateTag` no lo purga: precio y stock **visibles** pueden llegar con el retraso de `s-maxage`. El cobro no se ve afectado, porque el precio lo decide el servidor al crear el pedido. Medir las cabeceras en staging y acotar `s-maxage` si hace falta |
| Certificado SSL emitido por Firebase y registros A, AAAA y TXT que muestra el asistente. El TXT debe quedarse | Walisuma carga esos registros en el DNS de `walisuma.bo` (§7) |
| `trailingSlash: true` | Conserva las URL de WordPress, como exige `CLAUDE.md` |

### 6.3 Pendiente bloqueante: límite de intentos detrás de Firebase

`lib/security/rate-limit.ts` toma **el último** valor de `X-Forwarded-For`. Detrás de Firebase Hosting, ese valor pasa a ser el del CDN y todos los visitantes compartirían un mismo cupo. Además, con ingress `All`, alguien puede llamar directamente a `*.run.app` con un `X-Forwarded-For` inventado. Antes de asignar el dominio hay que:

1. Hacer configurable el número de saltos de confianza (`TRUSTED_PROXY_HOPS`, 0 por omisión, que es el comportamiento actual) y probarlo en staging con Firebase Hosting y **dos clientes distintos**: comprobar qué posición de `X-Forwarded-For` trae la IP real.
2. Decidir qué hacer con el acceso directo a `*.run.app`. Firebase no puede añadir una cabecera secreta a la solicitud, porque sus `headers` se aplican a la respuesta. Las opciones son: (a) en producción, rechazar o redirigir a `https://walisuma.bo` las solicitudes cuyo `Host` sea `*.run.app`, lo que no detiene a quien falsifique cabeceras; (b) aceptar que el límite por IP es un control de abuso y no de seguridad, porque las API que cambian estado ya se protegen con mismo origen, token HMAC y firma del webhook (ARQUITECTURA.md §5); (c) pasar al balanceador con NEG serverless e ingress restringido (unos USD 18/mes). **Recomendación: (b) más (a)**, registradas como riesgo aceptado en el acta. Lo decide Andres.

## 7. Secret Manager en la cuenta de Walisuma

| Secreto | Origen | Quién lo escribe |
|---|---|---|
| `walisuma-order-token-secret`, `walisuma-payment-webhook-secret`, `walisuma-revalidate-secret` | Aleatorios de 48 bytes que genera el bootstrap. Nadie los ve | El bootstrap, una vez |
| `walisuma-odoo-api-key` | La clave API del Odoo de Walisuma, leída sin eco | El administrador de Walisuma al correr el bootstrap, o NovuChat después con `secretVersionAdder` |
| Credenciales del proveedor de pago (frentes 1 y 2) | Libélula o BISA | Igual que la anterior, cuando esos frentes definan los nombres |

- Los secretos **no se copian** desde el proyecto de staging de NovuChat. Producción genera los suyos.
- Recomendado (GCP-06): habilitar los Data Access logs `DATA_READ` de Secret Manager en producción (03-hardening-por-nube.md §1.1).

## 8. Costo mensual estimado (us-east1)

Tarifas oficiales consultadas el 2026-12-29 (las cifras en USD son de las páginas citadas; los totales son cálculo propio con 730 h por mes):

| Concepto | Tarifa (fuente) | Supuesto | USD/mes |
|---|---|---|---|
| Cloud Run, instancia mínima inactiva | CPU inactiva USD 0,0000025/vCPU-s; memoria inactiva USD 0,0000025/GiB-s (cloud.google.com/run/pricing, Tier 1, facturación por solicitud) | 1 vCPU + 0,5 GiB × 2.628.000 s | ≈ 9,86 |
| Cloud Run, uso activo | USD 0,000024/vCPU-s; USD 0,0000025/GiB-s; USD 0,40 por millón de solicitudes. Nivel gratuito: 180.000 vCPU-s, 360.000 GiB-s y 2 M de solicitudes | Tráfico de una tienda pequeña, dentro del nivel gratuito | 0 – 2 |
| Secret Manager | USD 0,06 por versión activa al mes; gratis 6 versiones y 10.000 accesos (cloud.google.com/secret-manager/pricing) | 4 a 6 secretos | 0 – 0,36 |
| Artifact Registry | ≈ USD 0,10/GiB-mes; gratis 0,5 GiB (cloud.google.com/artifact-registry/pricing) | 30 versiones de unos 0,2 GiB **(verificar el tamaño real)** | ≈ 0,5 – 0,6 |
| Firebase Hosting | Almacenamiento gratis hasta 10 GB, luego USD 0,026/GB; transferencia gratis hasta 10 GB/mes, luego USD 0,15/GB (firebase.google.com/docs/hosting/usage-quotas-pricing) | 10–20 GB de transferencia, con fotos WebP | 0 – 1,5 |
| Salida de Cloud Run hacia Firebase | **(verificar)** en la tarifa de red de Cloud Run | — | por verificar |
| Cloud Logging | Nivel gratuito por proyecto **(verificar)** | Registros sin datos personales | 0 |
| **Total estimado** | | | **≈ 11 – 15** |

- Sin `min-instances` (con arranques en frío de 1 a 3 s), el total baja a ≈ USD 1 – 5.
- Presupuesto recomendado: **USD 50/mes** con alertas al 50, 90 y 100 % y por previsión (GCP-07). Lo crea el bootstrap con `--presupuesto 50`.
- La comparación descartada: un balanceador global cuesta USD 0,025 por hora por regla de reenvío (≈ USD 18,25/mes) más procesamiento de datos (cloud.google.com/vpc/network-pricing).
- Staging en Walisuma (fase 2) escala a cero: ≈ USD 0 – 1.
- Los cobros del proveedor de pago son aparte (frentes 1 y 2).

## 9. Orden de ejecución

| Fase | Paso | Quién | Botón |
|---|---|---|---|
| 0 | Checklist del cliente (§11) entregado | Walisuma | — |
| 1 | PR: `TRUSTED_PROXY_HOPS` y su prueba (§6.3), `firebase.json` y componente o paso de Firebase en el pipeline, `.devsecops.yml` con el ID real del proyecto | Sesión del sitio | Fusión |
| 2 | `bootstrap-gcp.sh --ambiente production --simular` (§12) y revisión del plan | Administrador de Walisuma (con Andres) | — |
| 3 | `bootstrap-gcp.sh` aplicado | Administrador de Walisuma | Sí |
| 4 | `setup-oidc-gcp.sh --ambiente prod --modo A` y carga en el Environment | Andres o su sesión local | Sí (IAM) |
| 5 | Environment `production` con revisor | Andres | Sí |
| 6 | Pase (`/pase-a-produccion`): acta, tag `vX.Y.Z` y aprobación del Environment | Andres | Sí (producción) |
| 7 | Firebase Hosting: añadir Firebase al proyecto, primer `firebase deploy --only hosting` (por el pipeline) y comprobar en `walisuma-bo-prod.web.app` | Pipeline o administrador | Sí |
| 8 | Dominio: TTL a 300 s un día antes; agregar `walisuma.bo` y `www` en Firebase Hosting; cargar los TXT y A del asistente; esperar el certificado | Walisuma (DNS) y Andres | Sí |
| 9 | Search Console: enviar `https://walisuma.bo/sitemap.xml` | Walisuma | — |
| 10 | Fase 2 (D2): staging en `walisuma-bo-staging`, WIF de staging, variables, y apagado y borrado de `walisuma-site-staging` y del proyecto `walisuma-site` de NovuChat | Andres | Sí, en cada paso |

Requisitos del relevo que siguen vigentes: el proveedor de QR o de tarjeta real y el Odoo real conectados antes del paso 6. La aplicación rechaza el pago simulado en producción.

## 10. Avisos a SeguridadGeneral

1. CR-02 indica `internal-and-cloud-load-balancing` «detrás de un balanceador o de Firebase Hosting». La documentación de Firebase Hosting (2026-12-29) indica que los rewrites nativos exigen ingress `All`: hay que corregir el control o documentar la excepción.
2. `03-hardening-por-nube.md` debería mencionar que el mapeo de dominios de Cloud Run no está recomendado para producción (§6.1).

## 11. Checklist para Walisuma (en este orden)

1. **Dominio y DNS:** confirmar quién administra la zona de `walisuma.bo` (NIC.bo o el proveedor de DNS actual) y dar a una persona de Walisuma acceso para crear registros TXT, A y AAAA. El WordPress actual sigue encendido hasta confirmar el cambio.
2. **Cloud Identity Free:** alta con el dominio `walisuma.bo`, verificando el dominio con un TXT. Crear dos cuentas de administración con 2FA (titular y suplente).
3. **Organización de GCP:** confirmar que aparece en la consola y asignar Organization Administrator a esas dos cuentas.
4. **Cuenta de facturación:** a nombre de Walisuma, con medio de pago y la moneda que corresponda. Entregar a Andres su ID (no es secreto, pero tampoco va al repositorio público).
5. **Proyecto de producción:** crearlo dentro de la organización (ID propuesto: `walisuma-bo-prod`), vincularlo a la cuenta de facturación y entregar el ID.
6. **Grupo `operadores-walisuma@walisuma.bo`:** crearlo con miembros externos permitidos y agregar las cuentas de NovuChat que indique Andres.
7. **Contactos de alertas:** correos de Walisuma que recibirán las alertas de presupuesto (los administradores de facturación las reciben por omisión).
8. **Odoo:** usuario de integración con clave API y lista de precios en USD (`INTEGRACION-ODOO.md`), para que el administrador la cargue sin eco en el paso 3.
9. **Ventana para el cambio de DNS:** fecha y hora de bajo tráfico, con el TTL bajado un día antes.

## 12. Bootstrap de producción (`infra/gcp/bootstrap-gcp.sh` v1.3)

```bash
infra/gcp/bootstrap-gcp.sh --project walisuma-bo-prod --ambiente production \
  --organizacion <ID-ORG> --cuenta-facturacion <XXXXXX-XXXXXX-XXXXXX> --presupuesto 50 \
  --grupo-operadores operadores-walisuma@walisuma.bo \
  --con-odoo --site-url https://walisuma.bo --min-instancias 1 --simular
```

Novedades de la v1.3, probadas con el gcloud simulado (`tests/bootstrap-gcp.test.ts`):

- En producción, `--organizacion`, `--cuenta-facturacion` y `--presupuesto` son obligatorios.
- **Antes de escribir nada**, comprueba que el proyecto cuelga de esa organización (`projects get-ancestors`) y factura a esa cuenta con la facturación activa. Así se evita aprovisionar producción en la cuenta del proveedor por error.
- Crea el presupuesto una sola vez y no cambia el monto de uno existente.
- Concede los roles del §4.2 al grupo operador. Solo acepta grupos y nunca concede owner, editor ni `secretAccessor`.
- Sin `--si` y sin terminal, termina con un mensaje en lugar de quedarse esperando la confirmación.
- El siguiente paso que imprime ya incluye `--ambiente prod --modo A`, que `setup-oidc-gcp.sh` exige.

## 13. Reversión

| Qué falla | Cómo se revierte |
|---|---|
| Una versión nueva | `gcloud run services update-traffic walisuma-site --to-revisions <anterior>=100 --region us-east1 --project walisuma-bo-prod` (operador o pipeline). Ver 06-rollback-e-incidentes.md |
| Firebase Hosting (configuración) | `firebase hosting:rollback` o volver a la versión anterior desde la consola |
| El dominio | Restaurar los registros DNS anteriores, que apuntan al WordPress encendido. Con TTL de 300 s, la propagación tarda minutos |
| El bootstrap a medias | Es idempotente: se repite. No rota secretos vigentes ni reemplaza la imagen de un servicio existente |
| Toda la mudanza | Staging en NovuChat sigue intacto hasta la fase 2, y el DNS no cambia hasta el paso 8. Antes de ese paso, revertir es no publicar el dominio |
| Salida de NovuChat como operador | Walisuma vacía el grupo operador, retira el Environment o el WIF si cambia de proveedor, y rota los secretos con su propia cuenta |
