#!/usr/bin/env bash
# ==============================================================================
# bootstrap-gcp.sh — Infraestructura de walisuma.bo en un proyecto de GCP
# ==============================================================================
# Versión: 1.2 | Fecha: 2026-12-22
#
# Complementa a setup-oidc-gcp.sh del estándar DevSecOps (que crea la federación
# WIF y la SA de despliegue). Este script crea, de forma idempotente, lo que la
# aplicación necesita en el proyecto:
#   - APIs: Cloud Run, Artifact Registry, Secret Manager, IAM.
#   - Artifact Registry `apps` (Docker, etiquetas inmutables y limpieza: AR-01..03).
#   - SA de runtime dedicada sin roles de proyecto (CR-01).
#   - Secretos generados aquí, sin mostrarse (ORDER_TOKEN_SECRET,
#     PAYMENT_WEBHOOK_SECRET, REVALIDATE_SECRET) y, con --con-odoo, ODOO_API_KEY
#     leída sin eco; acceso solo de la SA de runtime a cada secreto (CR-04). Un
#     secreto existente sin versiones recibe su primera versión; nunca se rota uno vigente.
#   - Servicio de Cloud Run con una imagen provisional, variables no secretas,
#     secretos, límites de escala (CR-08) y acceso público (sitio web).
# El pipeline reemplaza después la imagen; las variables y los límites que fija
# este script se conservan en cada despliegue.
#
# Uso:
#   infra/gcp/bootstrap-gcp.sh --project ID --ambiente staging|production
#       [--region us-east1] [--servicio walisuma-site] [--site-url URL]
#       [--max-instancias N] [--min-instancias N] [--con-odoo]
#       [--odoo-url URL --odoo-db DB --odoo-pricelist-id N
#        --odoo-category-model product.public.category|product.category]
#       [--simular] [--si]
#
#   --simular  muestra los comandos sin ejecutar nada que escriba.
#   --si       no pide confirmación.
#
# Requisitos: gcloud autenticado con una cuenta que administre el proyecto
# (Owner, o Editor + Security Admin + Secret Manager Admin), openssl.
# Códigos de salida: 0 ok · 2 uso · 3 prerrequisito ausente o recurso que no se pudo consultar.
# ==============================================================================
set -euo pipefail

SCRIPT_VERSION="1.2"
PROYECTO="" AMBIENTE="" REGION="us-east1" SERVICIO="walisuma-site" SITE_URL=""
MAX_INST="" MIN_INST="0" CON_ODOO=0 SIMULAR=0 SI=0
ODOO_URL="" ODOO_DB="" ODOO_PRICELIST_ID="" ODOO_CATEGORY_MODEL="product.public.category"
REPO_AR="apps"
SA_NOMBRE="walisuma-site-run"
IMAGEN_PROVISIONAL="us-docker.pkg.dev/cloudrun/container/hello"

die() { echo "ERROR: $2" >&2; exit "$1"; }
info() { printf '\n== %s\n' "$*"; }
ok() { printf '   ✓ %s\n' "$*"; }

uso() { sed -n '/^# Uso:/,/^# Códigos/p' "$0" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROYECTO="${2:?}"; shift 2 ;;
    --ambiente) AMBIENTE="${2:?}"; shift 2 ;;
    --region) REGION="${2:?}"; shift 2 ;;
    --servicio) SERVICIO="${2:?}"; shift 2 ;;
    --site-url) SITE_URL="${2:?}"; shift 2 ;;
    --max-instancias) MAX_INST="${2:?}"; shift 2 ;;
    --min-instancias) MIN_INST="${2:?}"; shift 2 ;;
    --con-odoo) CON_ODOO=1; shift ;;
    --odoo-url) ODOO_URL="${2:?}"; shift 2 ;;
    --odoo-db) ODOO_DB="${2:?}"; shift 2 ;;
    --odoo-pricelist-id) ODOO_PRICELIST_ID="${2:?}"; shift 2 ;;
    --odoo-category-model) ODOO_CATEGORY_MODEL="${2:?}"; shift 2 ;;
    --simular) SIMULAR=1; shift ;;
    --si) SI=1; shift ;;
    --version) echo "$SCRIPT_VERSION"; exit 0 ;;
    -h|--help) uso; exit 0 ;;
    *) die 2 "Opción desconocida: $1 (use --help)" ;;
  esac
done

[[ -n "$PROYECTO" ]] || die 2 "Falta --project"
[[ "$AMBIENTE" == "staging" || "$AMBIENTE" == "production" ]] || die 2 "--ambiente debe ser staging o production"
[[ "$PROYECTO" =~ ^[a-z][-a-z0-9]{4,28}[a-z0-9]$ ]] || die 2 "ID de proyecto no válido: $PROYECTO"
[[ "$REGION" =~ ^[a-z]+-[a-z]+[0-9]$ ]] || die 2 "Región no válida: $REGION"
[[ "$SERVICIO" =~ ^[a-z]([-a-z0-9]{0,47}[a-z0-9])?$ ]] || die 2 "Nombre de servicio no válido: $SERVICIO"
[[ "$ODOO_CATEGORY_MODEL" == "product.public.category" || "$ODOO_CATEGORY_MODEL" == "product.category" ]] || die 2 "--odoo-category-model no válido"
# Staging corre con catálogo semilla y pago simulado, cuyo estado vive en memoria:
# una sola instancia mantiene coherentes pedido, QR y sondeo. Con Odoo y un
# proveedor de pago real el servicio no guarda estado y puede escalar.
[[ -n "$MAX_INST" ]] || { if [[ "$AMBIENTE" == "staging" ]]; then MAX_INST=1; else MAX_INST=4; fi; }
[[ "$MAX_INST" =~ ^[0-9]+$ && "$MIN_INST" =~ ^[0-9]+$ && "$MAX_INST" -ge 1 && "$MIN_INST" -le "$MAX_INST" ]] || die 2 "Límites de instancias no válidos"
if [[ "$AMBIENTE" == "production" && "$CON_ODOO" -eq 0 ]]; then
  die 2 "Producción requiere --con-odoo: el catálogo semilla solo es para staging"
fi

command -v gcloud >/dev/null || die 3 "No se encontró gcloud"
command -v openssl >/dev/null || die 3 "No se encontró openssl"
CUENTA="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | head -n1)"
[[ -n "$CUENTA" ]] || die 3 "gcloud no tiene una cuenta activa: ejecute 'gcloud auth login'"
gcloud projects describe "$PROYECTO" --format='value(projectId)' >/dev/null 2>&1 \
  || die 3 "El proyecto $PROYECTO no existe o la cuenta $CUENTA no tiene acceso"

SA_EMAIL="${SA_NOMBRE}@${PROYECTO}.iam.gserviceaccount.com"
SECRETOS_GENERADOS=(ORDER_TOKEN_SECRET PAYMENT_WEBHOOK_SECRET REVALIDATE_SECRET)
nombre_secreto() { echo "walisuma-$(echo "$1" | tr '[:upper:]_' '[:lower:]-')"; }

# Indica si un recurso existe: 0 existe, 1 Google confirma que no existe. Cualquier
# otro fallo (red, permisos, API aún sin propagar) se reintenta y, si persiste,
# detiene el script: tratarlo como «no existe» rotaría un secreto vigente o
# volvería a desplegar la imagen provisional sobre un servicio en uso.
existe() { # $@ comando «describe»
  local error intento
  for intento in 1 2 3; do
    if error="$("$@" 2>&1 >/dev/null)"; then return 0; fi
    if grep -qE 'NOT_FOUND:|Cannot find service' <<<"$error"; then return 1; fi
    # En simulación las API pueden estar sin habilitar (proyecto nuevo): solo se muestra el plan.
    if [[ "$SIMULAR" -eq 1 ]] && grep -qE 'SERVICE_DISABLED|has not been used in project|is not enabled' <<<"$error"; then return 1; fi
    [[ "$intento" -eq 3 ]] || sleep "${ESPERA_REINTENTO:-10}"
  done
  echo "$error" >&2
  die 3 "No se pudo comprobar si el recurso existe ($*). No se modificó; repita el script"
}

# Ejecuta un comando que escribe; en simulación solo lo muestra.
ejecutar() {
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] %s\n' "$*"; return 0; fi
  "$@"
}

if [[ "$CON_ODOO" -eq 1 ]]; then
  [[ -n "$ODOO_URL" ]] || read -rp "URL de Odoo (https://...): " ODOO_URL || true
  [[ -n "$ODOO_DB" ]] || read -rp "Base de datos de Odoo: " ODOO_DB || true
  [[ -n "$ODOO_PRICELIST_ID" ]] || read -rp "Id de la lista de precios en USD: " ODOO_PRICELIST_ID || true
  [[ "$ODOO_URL" =~ ^https://[^[:space:],]+$ ]] || die 2 "ODOO_URL debe empezar con https:// (sin espacios ni comas)"
  [[ "$ODOO_DB" =~ ^[A-Za-z0-9_.-]+$ ]] || die 2 "Nombre de base de datos no válido"
  [[ "$ODOO_PRICELIST_ID" =~ ^[0-9]+$ ]] || die 2 "ODOO_PRICELIST_ID debe ser numérico"
fi

cat <<RESUMEN

walisuma.bo · bootstrap de GCP v${SCRIPT_VERSION}
  Cuenta:     ${CUENTA}
  Proyecto:   ${PROYECTO}   Región: ${REGION}   Ambiente: ${AMBIENTE}
  Servicio:   ${SERVICIO}   Instancias: ${MIN_INST}..${MAX_INST}
  SA runtime: ${SA_EMAIL}
  Odoo:       $([[ "$CON_ODOO" -eq 1 ]] && echo "${ODOO_URL} (${ODOO_DB})" || echo "no (catálogo semilla)")
  Modo:       $([[ "$SIMULAR" -eq 1 ]] && echo "SIMULACIÓN (no escribe)" || echo "APLICAR")
RESUMEN
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 ]]; then
  read -rp "¿Continuar? Escriba SI para aplicar: " r
  [[ "$r" == "SI" ]] || { echo "Cancelado."; exit 0; }
fi

info "APIs"
ejecutar gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project "$PROYECTO" --quiet
ok "APIs habilitadas"

info "Artifact Registry (AR-01, AR-02, AR-03)"
if existe gcloud artifacts repositories describe "$REPO_AR" --location "$REGION" --project "$PROYECTO"; then
  inmutable="$(gcloud artifacts repositories describe "$REPO_AR" --location "$REGION" --project "$PROYECTO" --format='value(dockerConfig.immutableTags)')"
  [[ "${inmutable,,}" == "true" ]] || echo "   ! El repositorio $REPO_AR existe sin etiquetas inmutables (AR-02): corríjalo en la consola"
  ok "Repositorio $REPO_AR ya existía"
else
  ejecutar gcloud artifacts repositories create "$REPO_AR" --repository-format=docker --location "$REGION" \
    --project "$PROYECTO" --immutable-tags --description "Imágenes de aplicaciones (estándar DevSecOps)"
  ok "Repositorio $REPO_AR creado con etiquetas inmutables"
fi
politica="$(mktemp)"; trap 'rm -f "$politica"' EXIT
cat > "$politica" <<'JSON'
[
  { "name": "conservar-30-recientes", "action": { "type": "Keep" }, "mostRecentVersions": { "keepCount": 30 } },
  { "name": "borrar-antiguas", "action": { "type": "Delete" }, "condition": { "tagState": "ANY", "olderThan": "30d" } }
]
JSON
ejecutar gcloud artifacts repositories set-cleanup-policies "$REPO_AR" --location "$REGION" --project "$PROYECTO" \
  --policy "$politica" --no-dry-run --quiet
ok "Limpieza: 30 versiones recientes; el resto se borra a los 30 días"

info "SA de runtime (CR-01)"
if existe gcloud iam service-accounts describe "$SA_EMAIL" --project "$PROYECTO"; then
  ok "$SA_EMAIL ya existía"
else
  ejecutar gcloud iam service-accounts create "$SA_NOMBRE" --project "$PROYECTO" \
    --display-name "walisuma.bo (Cloud Run runtime)" --description "Sin roles de proyecto: solo lee sus secretos"
  ok "$SA_EMAIL creada"
fi

info "Secretos (CR-04): los valores no se muestran ni se escriben en disco"
# Crea el secreto si no existe; a uno existente sin versiones solo le agrega la primera.
# Nunca rota uno vigente. Si la última versión está deshabilitada o destruida, se detiene.
crear_secreto() { # $1 nombre del secreto; el valor llega por stdin
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] gcloud secrets create %s --data-file=-\n' "$1"; cat >/dev/null; return 0; fi
  gcloud secrets create "$1" --project "$PROYECTO" --replication-policy=automatic \
    --labels=app=walisuma-site --data-file=- >/dev/null
}
agregar_version() { # $1 nombre del secreto; el valor llega por stdin
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] gcloud secrets versions add %s --data-file=-\n' "$1"; cat >/dev/null; return 0; fi
  gcloud secrets versions add "$1" --project "$PROYECTO" --data-file=- >/dev/null
}
# Deja en ESTADO_SECRETO «vigente», «sin-versiones» o «no-existe». Se detiene si la última
# versión (la que lee «:latest») está deshabilitada o destruida: decidirlo es de una persona.
revisar_secreto() { # $1 nombre del secreto
  if ! existe gcloud secrets describe "$1" --project "$PROYECTO"; then ESTADO_SECRETO="no-existe"; return 0; fi
  local ultima
  ultima="$(gcloud secrets versions list "$1" --project "$PROYECTO" --sort-by=~createTime --limit=1 --format='value(state)')" \
    || die 3 "No se pudieron consultar las versiones de $1. No se modificó; repita el script"
  case "$ultima" in
    ENABLED) ESTADO_SECRETO="vigente" ;;
    "") ESTADO_SECRETO="sin-versiones" ;;
    *) die 3 "La última versión de $1 está $ultima y Cloud Run no podría leerla: habilítela o agregue una versión a mano (el script no rota secretos)" ;;
  esac
}
# Deja en CLAVE_ODOO la clave leída sin eco; en simulación no la pide.
leer_clave_odoo() {
  CLAVE_ODOO=""
  if [[ "$SIMULAR" -eq 1 ]]; then echo "   [simulación] se pediría la clave API de Odoo (sin eco)"; return 0; fi
  read -rsp "Clave API de Odoo (no se muestra): " CLAVE_ODOO || [[ -n "$CLAVE_ODOO" ]] \
    || die 2 "No se pudo leer la clave API de Odoo: ejecute el script en una terminal"
  echo
  [[ ${#CLAVE_ODOO} -ge 16 ]] || die 2 "La clave de Odoo parece incompleta (mínimo 16 caracteres)"
}
SECRETOS_SERVICIO=()
for var in "${SECRETOS_GENERADOS[@]}"; do
  s="$(nombre_secreto "$var")"
  revisar_secreto "$s"
  case "$ESTADO_SECRETO" in
    vigente) ok "$s ya existía (no se rota)" ;;
    sin-versiones)
      openssl rand -base64 48 | tr -d '\n' | agregar_version "$s"
      ok "$s existía sin versiones: se le agregó una con 48 bytes aleatorios" ;;
    no-existe)
      openssl rand -base64 48 | tr -d '\n' | crear_secreto "$s"
      ok "$s creado con 48 bytes aleatorios" ;;
  esac
  SECRETOS_SERVICIO+=("${var}=${s}:latest")
done
if [[ "$CON_ODOO" -eq 1 ]]; then
  s="$(nombre_secreto ODOO_API_KEY)"
  revisar_secreto "$s"
  case "$ESTADO_SECRETO" in
    vigente) ok "$s ya existía (para rotarla: gcloud secrets versions add $s --data-file=-)" ;;
    sin-versiones)
      leer_clave_odoo
      printf '%s' "$CLAVE_ODOO" | agregar_version "$s"; unset CLAVE_ODOO
      ok "$s existía sin versiones: se le agregó una con la clave leída" ;;
    no-existe)
      leer_clave_odoo
      printf '%s' "$CLAVE_ODOO" | crear_secreto "$s"; unset CLAVE_ODOO
      ok "$s creado" ;;
  esac
  SECRETOS_SERVICIO+=("ODOO_API_KEY=${s}:latest")
fi
for par in "${SECRETOS_SERVICIO[@]}"; do
  s="${par#*=}"; s="${s%:latest}"
  ejecutar gcloud secrets add-iam-policy-binding "$s" --project "$PROYECTO" \
    --member "serviceAccount:${SA_EMAIL}" --role roles/secretmanager.secretAccessor --condition=None --quiet --format=none
done
ok "La SA de runtime lee solo sus ${#SECRETOS_SERVICIO[@]} secretos"

info "Cloud Run (CR-01, CR-04, CR-08)"
VARS="APP_ENV=${AMBIENTE},EXCHANGE_RATE_USD_BOB=6.96,PAYMENT_QR_EXPIRY_MINUTES=30"
if [[ "$CON_ODOO" -eq 1 ]]; then
  VARS+=",COMMERCE_PROVIDER=odoo,ODOO_URL=${ODOO_URL},ODOO_DB=${ODOO_DB},ODOO_PROTOCOL=json2"
  VARS+=",ODOO_PRICELIST_ID=${ODOO_PRICELIST_ID},ODOO_CATEGORY_MODEL=${ODOO_CATEGORY_MODEL},EXCHANGE_RATE_SOURCE=odoo"
else
  VARS+=",COMMERCE_PROVIDER=seed,EXCHANGE_RATE_SOURCE=fixed"
fi
[[ -n "$SITE_URL" ]] && VARS+=",SITE_URL=${SITE_URL}"
SECRETOS_CSV="$(IFS=,; echo "${SECRETOS_SERVICIO[*]}")"
COMUNES=(--project "$PROYECTO" --region "$REGION" --service-account "$SA_EMAIL"
  --cpu 1 --memory 512Mi --concurrency 80 --timeout 60 --cpu-boost --execution-environment gen2
  --min-instances "$MIN_INST" --max-instances "$MAX_INST" --ingress all --quiet)

if existe gcloud run services describe "$SERVICIO" --region "$REGION" --project "$PROYECTO"; then
  ejecutar gcloud run services update "$SERVICIO" "${COMUNES[@]}" --update-env-vars "$VARS" --update-secrets "$SECRETOS_CSV"
  ok "Servicio $SERVICIO actualizado (la imagen no cambia)"
else
  ejecutar gcloud run deploy "$SERVICIO" "${COMUNES[@]}" --image "$IMAGEN_PROVISIONAL" --port 8080 \
    --set-env-vars "$VARS" --set-secrets "$SECRETOS_CSV" --allow-unauthenticated --labels app=walisuma-site
  ok "Servicio $SERVICIO creado con la imagen provisional (el pipeline la reemplaza)"
fi

if [[ "$SIMULAR" -eq 0 ]]; then
  URL="$(gcloud run services describe "$SERVICIO" --region "$REGION" --project "$PROYECTO" --format='value(status.url)')"
  if [[ -z "$SITE_URL" && -n "$URL" ]]; then
    gcloud run services update "$SERVICIO" --region "$REGION" --project "$PROYECTO" --update-env-vars "SITE_URL=${URL}" --quiet >/dev/null
    ok "SITE_URL=${URL}"
  fi
else
  URL="https://${SERVICIO}-<hash>.${REGION}.run.app"
fi

ENV_MAYUS="$([[ "$AMBIENTE" == "staging" ]] && echo STAGING || echo PROD)"
SECRETOS_LISTA="$(for p in "${SECRETOS_SERVICIO[@]}"; do s="${p#*=}"; printf '%s,' "${s%:latest}"; done)"
cat <<FIN

== Listo (${AMBIENTE}). Valores para GitHub → Settings → Secrets and variables → Actions → Variables:
   GCP_REGION=${REGION}
   ARTIFACT_REGISTRY_REPO=${REPO_AR}
   CLOUD_RUN_SA_${ENV_MAYUS}=${SA_EMAIL}
   HEALTH_PATH=/health/
   CLOUD_RUN_SECRETS (varias líneas; la misma lista en ambos ambientes si coinciden):
$(for p in "${SECRETOS_SERVICIO[@]}"; do printf '     %s\n' "$p"; done)

== Siguiente paso: federación WIF y SA de despliegue (script del estándar):
   setup-oidc-gcp.sh --project ${PROYECTO} --owner AndresAlberdi --repo Walisuma-Site \\
     --ambiente $([[ "$AMBIENTE" == "staging" ]] && echo staging || echo prod) --sin-firebase \\
     --sa-runtime ${SA_EMAIL} --secretos ${SECRETOS_LISTA%,}

   URL del servicio: ${URL}
FIN
if [[ "$AMBIENTE" == "production" ]]; then
  echo "   ! PAYMENT_PROVIDER no está definido: la aplicación rechaza el pago simulado en producción"
  echo "     y no aceptará pedidos hasta integrar el proveedor de QR (docs/PAGOS-QR.md)."
fi
