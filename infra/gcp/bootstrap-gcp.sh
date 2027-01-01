#!/usr/bin/env bash
# ==============================================================================
# bootstrap-gcp.sh — Infraestructura de walisuma.bo en un proyecto de GCP
# ==============================================================================
# Versión: 1.6 | Fecha: 2027-01-01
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
#     En producción no se genera PAYMENT_WEBHOOK_SECRET: su valor lo define el proveedor
#     de pago, y uno aleatorio haría fallar la firma de todos los avisos.
#   - Con --turnstile-site-key (anti-bot, obligatorio en producción para vender): fija
#     TURNSTILE_SITE_KEY y pide sin eco TURNSTILE_SECRET_KEY.
#   - Con --manejoqr-url (cobro con QR): fija PAYMENT_PROVIDER=manejoqr y MANEJOQR_API_URL,
#     y pide sin eco MANEJOQR_API_TOKEN y PAYMENT_WEBHOOK_SECRET, que entrega el proveedor
#     (en ningún ambiente se genera al azar con esta opción).
#     Los valores leídos llegan a Secret Manager por la entrada estándar: nunca van en la
#     línea de comandos, en la salida ni en disco. Un secreto vigente no se pide ni se rota.
#   - Servicio de Cloud Run con una imagen provisional, variables no secretas,
#     secretos, límites de escala (CR-08) y acceso público (sitio web). En producción el
#     acceso público se da con --no-invoker-iam-check, que Google recomienda cuando la
#     organización restringe dominios (iam.allowedPolicyMemberDomains impide `allUsers`).
#   - Con --organizacion y --cuenta-facturacion (obligatorios en producción):
#     comprueba, antes de escribir nada, que el proyecto cuelga de la organización
#     del titular (Walisuma) y factura a su cuenta; no a la del proveedor.
#   - Con --presupuesto (obligatorio en producción, GCP-07): presupuesto mensual
#     del proyecto con alertas a 50/90/100 % y por previsión.
#   - Con --grupo-operadores: el grupo del operador (NovuChat) recibe roles/run.admin,
#     roles/logging.viewer y roles/monitoring.viewer en el proyecto y
#     roles/secretmanager.secretVersionAdder solo sobre los secretos que recibe de
#     terceros (hoy, la clave de Odoo). Los secretos generados aquí (HMAC) no: poder
#     escribirlos equivale a conocerlos. Nunca owner/editor (GCP-02) ni lectura de secretos.
# El pipeline reemplaza después la imagen; las variables y los límites que fija
# este script se conservan en cada despliegue.
#
# Uso:
#   infra/gcp/bootstrap-gcp.sh --project ID --ambiente staging|production
#       [--region us-east1] [--servicio walisuma-site] [--site-url URL]
#       [--max-instancias N] [--min-instancias N] [--con-odoo]
#       [--odoo-url URL --odoo-db DB --odoo-pricelist-id N
#        --odoo-category-model product.public.category|product.category
#        --odoo-shipping-product-id N (obligatorio en producción) --odoo-track-stock
#        --odoo-protocol json2|jsonrpc (omisión json2) --odoo-login USUARIO (obligatorio con jsonrpc)
#        --odoo-company-id N --odoo-published-field CAMPO --odoo-extra-images
#        --sin-campo-publicado]
#       [--turnstile-site-key CLAVE] [--manejoqr-url https://...]
#       [--webhook-del-proveedor-cargado]
#       [--organizacion ORG_ID --cuenta-facturacion XXXXXX-XXXXXX-XXXXXX]
#       [--presupuesto USD] [--grupo-operadores GRUPO@DOMINIO]
#       [--simular] [--si]
#
#   --simular  muestra los comandos sin ejecutar nada que escriba.
#   --si       no pide confirmación.
#   --odoo-published-field CAMPO  obligatorio en producción (is_published con website_sale): sin él
#              el sitio vendería productos no publicados.
#   --sin-campo-publicado  en su lugar, para un Odoo sin website_sale (docs/INTEGRACION-ODOO.md §1).
#   --webhook-del-proveedor-cargado  solo con --manejoqr-url, en staging: declara que la versión
#              vigente de walisuma-payment-webhook-secret es la del proveedor, y no un valor
#              generado antes por este script. Sin ella, el script se detiene.
#
# Requisitos: gcloud autenticado con una cuenta que administre el proyecto
# (Owner, o Editor + Security Admin + Secret Manager Admin), openssl. Con
# --presupuesto, además, Billing Account Administrator (o Costs Manager) en la cuenta.
# Códigos de salida: 0 ok · 2 uso · 3 prerrequisito ausente o recurso que no se pudo consultar.
# ==============================================================================
set -euo pipefail
# Sin traza, aunque se invoque con «bash -x»: mostraría los valores leídos.
set +x

SCRIPT_VERSION="1.6"
PROYECTO="" AMBIENTE="" REGION="us-east1" SERVICIO="walisuma-site" SITE_URL=""
MAX_INST="" MIN_INST="0" CON_ODOO=0 SIMULAR=0 SI=0
ORGANIZACION="" CUENTA_FACT="" PRESUPUESTO="" GRUPO_OPERADORES=""
ODOO_URL="" ODOO_DB="" ODOO_PRICELIST_ID="" ODOO_CATEGORY_MODEL="product.public.category"
ODOO_SHIPPING_PRODUCT_ID="" ODOO_TRACK_STOCK=0
ODOO_PROTOCOL="" ODOO_LOGIN="" ODOO_COMPANY_ID="" ODOO_PUBLISHED_FIELD="" ODOO_EXTRA_IMAGES=0
MANEJOQR_URL=""
TURNSTILE_SITE_KEY=""
WEBHOOK_CARGADO=0 SIN_CAMPO_PUBLICADO=0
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
    --odoo-shipping-product-id) ODOO_SHIPPING_PRODUCT_ID="${2:?}"; shift 2 ;;
    --odoo-track-stock) ODOO_TRACK_STOCK=1; shift ;;
    --odoo-protocol) ODOO_PROTOCOL="${2:?}"; shift 2 ;;
    --odoo-login) ODOO_LOGIN="${2:?}"; shift 2 ;;
    --odoo-company-id) ODOO_COMPANY_ID="${2:?}"; shift 2 ;;
    --odoo-published-field) ODOO_PUBLISHED_FIELD="${2:?}"; shift 2 ;;
    --odoo-extra-images) ODOO_EXTRA_IMAGES=1; shift ;;
    --sin-campo-publicado) SIN_CAMPO_PUBLICADO=1; shift ;;
    --turnstile-site-key) TURNSTILE_SITE_KEY="${2:?}"; shift 2 ;;
    --manejoqr-url) MANEJOQR_URL="${2:?}"; shift 2 ;;
    --webhook-del-proveedor-cargado) WEBHOOK_CARGADO=1; shift ;;
    --organizacion) ORGANIZACION="${2:?}"; shift 2 ;;
    --cuenta-facturacion) CUENTA_FACT="${2^^}"; shift 2 ;;
    --presupuesto) PRESUPUESTO="${2:?}"; shift 2 ;;
    --grupo-operadores) GRUPO_OPERADORES="${2,,}"; shift 2 ;;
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
[[ -z "$ODOO_SHIPPING_PRODUCT_ID" || "$ODOO_SHIPPING_PRODUCT_ID" =~ ^[1-9][0-9]*$ ]] || die 2 "--odoo-shipping-product-id debe ser un id numérico"
if [[ "$CON_ODOO" -eq 0 && ( -n "$ODOO_SHIPPING_PRODUCT_ID" || "$ODOO_TRACK_STOCK" -eq 1 ) ]]; then
  die 2 "--odoo-shipping-product-id y --odoo-track-stock requieren --con-odoo"
fi
if [[ "$CON_ODOO" -eq 0 && ( -n "$ODOO_PROTOCOL$ODOO_LOGIN$ODOO_COMPANY_ID$ODOO_PUBLISHED_FIELD" || "$ODOO_EXTRA_IMAGES" -eq 1 ) ]]; then
  die 2 "--odoo-protocol, --odoo-login, --odoo-company-id, --odoo-published-field y --odoo-extra-images requieren --con-odoo"
fi
[[ "$CON_ODOO" -eq 1 || "$SIN_CAMPO_PUBLICADO" -eq 0 ]] || die 2 "--sin-campo-publicado requiere --con-odoo"
[[ -z "$ODOO_PUBLISHED_FIELD" || "$SIN_CAMPO_PUBLICADO" -eq 0 ]] || die 2 "Use --odoo-published-field o --sin-campo-publicado, no las dos"
# Mismas reglas que lib/config.ts; además, sin comas ni espacios (van en la lista de --set-env-vars).
ODOO_PROTOCOL="${ODOO_PROTOCOL:-json2}"
[[ "$ODOO_PROTOCOL" == "json2" || "$ODOO_PROTOCOL" == "jsonrpc" ]] || die 2 "--odoo-protocol debe ser json2 o jsonrpc"
[[ "$ODOO_PROTOCOL" != "jsonrpc" || -n "$ODOO_LOGIN" ]] || die 2 "--odoo-protocol jsonrpc requiere --odoo-login"
[[ -z "$ODOO_LOGIN" || "$ODOO_LOGIN" =~ ^[^[:space:],]+$ ]] || die 2 "--odoo-login no admite espacios ni comas"
[[ -z "$ODOO_COMPANY_ID" || "$ODOO_COMPANY_ID" =~ ^[1-9][0-9]*$ ]] || die 2 "--odoo-company-id debe ser un id numérico"
[[ -z "$ODOO_PUBLISHED_FIELD" || "$ODOO_PUBLISHED_FIELD" =~ ^[a-z_]+$ ]] || die 2 "--odoo-published-field solo admite minúsculas y guion bajo"
[[ -z "$TURNSTILE_SITE_KEY" || "$TURNSTILE_SITE_KEY" =~ ^[A-Za-z0-9_-]{10,100}$ ]] || die 2 "--turnstile-site-key no tiene el formato de una clave de Turnstile"
# Las claves de prueba de Cloudflare aprueban a cualquiera (lib/config.ts).
CLAVE_PRUEBA_TURNSTILE='^[123]x0{10,}'
if [[ "$AMBIENTE" == "production" && "$TURNSTILE_SITE_KEY" =~ $CLAVE_PRUEBA_TURNSTILE ]]; then
  die 2 "--turnstile-site-key: las claves de prueba de Turnstile están prohibidas en producción"
fi
# Sin «@»: una dirección con usuario y contraseña dejaría un secreto en la línea de comandos y en las variables.
[[ -z "$MANEJOQR_URL" || "$MANEJOQR_URL" =~ ^https://[^[:space:],@]+$ ]] || die 2 "--manejoqr-url debe empezar con https:// (sin espacios, comas ni «@»)"
[[ "$WEBHOOK_CARGADO" -eq 0 || -n "$MANEJOQR_URL" ]] || die 2 "--webhook-del-proveedor-cargado requiere --manejoqr-url"
# Sin comas ni espacios: el valor va dentro de la lista de --set-env-vars.
[[ -z "$SITE_URL" || "$SITE_URL" =~ ^https://[^[:space:],]+$ ]] || die 2 "--site-url debe empezar con https:// (sin espacios ni comas)"
# Staging corre con catálogo semilla y pago simulado, cuyo estado vive en memoria:
# una sola instancia mantiene coherentes pedido, QR y sondeo. Con Odoo y un
# proveedor de pago real el servicio no guarda estado y puede escalar.
[[ -n "$MAX_INST" ]] || { if [[ "$AMBIENTE" == "staging" ]]; then MAX_INST=1; else MAX_INST=4; fi; }
[[ "$MAX_INST" =~ ^[0-9]+$ && "$MIN_INST" =~ ^[0-9]+$ && "$MAX_INST" -ge 1 && "$MIN_INST" -le "$MAX_INST" ]] || die 2 "Límites de instancias no válidos"
if [[ "$AMBIENTE" == "production" && "$CON_ODOO" -eq 0 ]]; then
  die 2 "Producción requiere --con-odoo: el catálogo semilla solo es para staging"
fi
[[ -z "$ORGANIZACION" || "$ORGANIZACION" =~ ^[0-9]{6,20}$ ]] || die 2 "--organizacion debe ser el ID numérico de la organización"
[[ -z "$CUENTA_FACT" || "$CUENTA_FACT" =~ ^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$ ]] || die 2 "--cuenta-facturacion debe tener el formato XXXXXX-XXXXXX-XXXXXX"
[[ -z "$PRESUPUESTO" || "$PRESUPUESTO" =~ ^[1-9][0-9]{0,5}$ ]] || die 2 "--presupuesto debe ser un monto entero en USD"
[[ -z "$PRESUPUESTO" || -n "$CUENTA_FACT" ]] || die 2 "--presupuesto requiere --cuenta-facturacion"
# Solo grupos: el acceso de personas a producción va por grupo, nunca por usuario suelto (GCP-02).
[[ -z "$GRUPO_OPERADORES" || "$GRUPO_OPERADORES" =~ ^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$ ]] \
  || die 2 "--grupo-operadores debe ser la dirección de un grupo de Google (grupo@dominio)"
if [[ "$AMBIENTE" == "production" ]]; then
  # Producción vive en la organización y la facturación del titular (docs/HOSTING-WALISUMA.md).
  [[ -n "$ORGANIZACION" && -n "$CUENTA_FACT" ]] \
    || die 2 "Producción requiere --organizacion y --cuenta-facturacion del titular (Walisuma)"
  [[ -n "$PRESUPUESTO" ]] || die 2 "Producción requiere --presupuesto (GCP-07)"
  # Sin él, la aplicación rechaza todo pedido con envío pagado (docs/INTEGRACION-ODOO.md).
  [[ -n "$ODOO_SHIPPING_PRODUCT_ID" ]] || die 2 "Producción requiere --odoo-shipping-product-id (producto de servicio «Envío» en Odoo)"
  # Sin el campo, el catálogo incluye todo producto vendible, esté publicado o no (lib/odoo/provider.ts).
  [[ -n "$ODOO_PUBLISHED_FIELD" || "$SIN_CAMPO_PUBLICADO" -eq 1 ]] \
    || die 2 "Producción requiere --odoo-published-field (is_published con website_sale) o, en un Odoo sin website_sale, --sin-campo-publicado"
fi
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 && ! -t 0 ]]; then
  die 2 "Sin terminal no se puede pedir la confirmación: use --simular para ver el plan o --si para aplicarlo"
fi

command -v gcloud >/dev/null || die 3 "No se encontró gcloud"
command -v openssl >/dev/null || die 3 "No se encontró openssl"
CUENTA="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | head -n1)"
[[ -n "$CUENTA" ]] || die 3 "gcloud no tiene una cuenta activa: ejecute 'gcloud auth login'"
# Sin preguntas de gcloud: con la salida descartada quedaría esperando una que no se ve.
# La confirmación de este script y la lectura de valores usan «read» y no se ven afectadas.
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
gcloud projects describe "$PROYECTO" --format='value(projectId)' >/dev/null 2>&1 \
  || die 3 "El proyecto $PROYECTO no existe o la cuenta $CUENTA no tiene acceso"

# Titularidad (solo lectura): el proyecto debe colgar de la organización indicada y
# facturar a la cuenta indicada. Evita aprovisionar producción en la cuenta del proveedor.
if [[ -n "$ORGANIZACION" ]]; then
  ancestros="$(gcloud projects get-ancestors "$PROYECTO" --format='value(type,id)' 2>/dev/null)" \
    || die 3 "No se pudieron leer los ancestros de $PROYECTO. No se modificó; repita el script"
  grep -qxE "organization[[:space:]]+${ORGANIZACION}" <<<"$ancestros" \
    || die 3 "El proyecto $PROYECTO no pertenece a la organización $ORGANIZACION: no se aprovisiona fuera de la organización del titular"
fi
if [[ -n "$CUENTA_FACT" ]]; then
  facturacion="$(gcloud billing projects describe "$PROYECTO" --format='value(billingEnabled,billingAccountName)' 2>/dev/null)" \
    || die 3 "No se pudo leer la facturación de $PROYECTO. No se modificó; repita el script"
  read -r fact_activa fact_cuenta <<<"$facturacion" || true
  [[ "${fact_activa,,}" == "true" && "$fact_cuenta" == "billingAccounts/${CUENTA_FACT}" ]] \
    || die 3 "El proyecto $PROYECTO no factura a la cuenta $CUENTA_FACT (o no tiene la facturación activa)"
fi

SA_EMAIL="${SA_NOMBRE}@${PROYECTO}.iam.gserviceaccount.com"
SECRETOS_GENERADOS=(ORDER_TOKEN_SECRET REVALIDATE_SECRET)
# Solo el proveedor simulado de staging firma con un valor propio; en producción, y con
# --manejoqr-url en cualquier ambiente, lo define el proveedor real.
[[ "$AMBIENTE" == "production" || -n "$MANEJOQR_URL" ]] || SECRETOS_GENERADOS+=(PAYMENT_WEBHOOK_SECRET)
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
  [[ "$ODOO_PRICELIST_ID" =~ ^[1-9][0-9]*$ ]] || die 2 "ODOO_PRICELIST_ID debe ser un número mayor que 0"
fi

cat <<RESUMEN

walisuma.bo · bootstrap de GCP v${SCRIPT_VERSION}
  Cuenta:     ${CUENTA}
  Proyecto:   ${PROYECTO}   Región: ${REGION}   Ambiente: ${AMBIENTE}
  Servicio:   ${SERVICIO}   Instancias: ${MIN_INST}..${MAX_INST}
  SA runtime: ${SA_EMAIL}
  Titular:    organización ${ORGANIZACION:-sin comprobar} · facturación ${CUENTA_FACT:-sin comprobar}
  Presupuesto:$([[ -n "$PRESUPUESTO" ]] && echo " ${PRESUPUESTO} USD/mes" || echo " no")
  Operadores: ${GRUPO_OPERADORES:-ninguno}
  Odoo:       $([[ "$CON_ODOO" -eq 1 ]] && echo "${ODOO_URL} (${ODOO_DB}), ${ODOO_PROTOCOL}" || echo "no (catálogo semilla)")
  Anti-bot:   $([[ -n "$TURNSTILE_SITE_KEY" ]] && echo "Turnstile" || echo "no indicado")
  Pago:       $([[ -n "$MANEJOQR_URL" ]] && echo "ManejoQRSimple (${MANEJOQR_URL})" || echo "no indicado")
  Modo:       $([[ "$SIMULAR" -eq 1 ]] && echo "SIMULACIÓN (no escribe)" || echo "APLICAR")
RESUMEN
if [[ "$AMBIENTE" == "staging" && "$CON_ODOO" -eq 1 && -z "$ODOO_PUBLISHED_FIELD" && "$SIN_CAMPO_PUBLICADO" -eq 0 ]]; then
  echo "   ! Sin --odoo-published-field, el sitio muestra y vende también los productos no publicados."
fi
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 ]]; then
  read -rp "¿Continuar? Escriba SI para aplicar: " r
  [[ "$r" == "SI" ]] || { echo "Cancelado."; exit 0; }
fi

info "APIs"
ejecutar gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project "$PROYECTO" --quiet
[[ -z "$PRESUPUESTO" ]] || ejecutar gcloud services enable billingbudgets.googleapis.com --project "$PROYECTO" --quiet
ok "APIs habilitadas"

if [[ -n "$PRESUPUESTO" ]]; then
  info "Presupuesto (GCP-07)"
  NOMBRE_PRESUPUESTO="${PROYECTO} mensual"
  # La API de presupuestos exige un proyecto de cuota con credenciales de usuario: --billing-project.
  if presupuestos="$(gcloud billing budgets list --billing-account "$CUENTA_FACT" --billing-project "$PROYECTO" \
      --filter "displayName=\"${NOMBRE_PRESUPUESTO}\"" --format='value(name)' 2>/dev/null)"; then
    :
  elif [[ "$SIMULAR" -eq 1 ]]; then
    presupuestos=""
    echo "   ! No se pudieron consultar los presupuestos (normal si la API aún no está habilitada); al aplicar se volverá a consultar"
  else
    die 3 "No se pudieron consultar los presupuestos de la cuenta $CUENTA_FACT (¿falta Billing Account Administrator o Costs Manager?). Solo se habilitaron APIs; repita el script"
  fi
  if [[ -n "$presupuestos" ]]; then
    ok "El presupuesto «${NOMBRE_PRESUPUESTO}» ya existía (no se cambia su monto)"
  else
    ejecutar gcloud billing budgets create --billing-account "$CUENTA_FACT" --billing-project "$PROYECTO" \
      --display-name "$NOMBRE_PRESUPUESTO" \
      --budget-amount "${PRESUPUESTO}USD" --threshold-rule percent=0.5 --threshold-rule percent=0.9 \
      --threshold-rule percent=1.0 --threshold-rule percent=1.0,basis=forecasted-spend \
      --filter-projects "projects/${PROYECTO}"
    ok "Presupuesto de ${PRESUPUESTO} USD/mes con alertas a 50/90/100 % y por previsión"
  fi
fi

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
# Deja en VALOR_LEIDO un valor entregado por un tercero, leído sin eco; en simulación no lo pide.
leer_secreto() { # $1 variable de la aplicación que recibirá el valor
  local etiqueta minimo
  case "$1" in
    ODOO_API_KEY) etiqueta="la clave API de Odoo" minimo=16 ;;
    TURNSTILE_SECRET_KEY) etiqueta="la clave secreta de Turnstile" minimo=20 ;;
    MANEJOQR_API_TOKEN) etiqueta="el token de ManejoQRSimple" minimo=32 ;;
    PAYMENT_WEBHOOK_SECRET) etiqueta="el secreto de los avisos de pago" minimo=32 ;;
    *) die 2 "Secreto sin reglas de lectura: $1" ;;
  esac
  # Con «unset», una variable heredada del entorno deja de exportarse a los procesos hijos.
  unset VALOR_LEIDO
  VALOR_LEIDO=""
  if [[ "$SIMULAR" -eq 1 ]]; then echo "   [simulación] se pediría ${etiqueta} (sin eco)"; return 0; fi
  read -rsp "${etiqueta^} (no se muestra): " VALOR_LEIDO || [[ -n "$VALOR_LEIDO" ]] \
    || die 2 "No se pudo leer ${etiqueta}: ejecute el script en una terminal"
  echo
  [[ ${#VALOR_LEIDO} -ge $minimo ]] || die 2 "Valor incompleto para ${etiqueta} (mínimo ${minimo} caracteres)"
  if [[ "$1" == "TURNSTILE_SECRET_KEY" ]]; then
    [[ "$VALOR_LEIDO" =~ ^[A-Za-z0-9_-]{20,200}$ ]] || die 2 "La clave secreta de Turnstile no tiene el formato esperado"
    if [[ "$AMBIENTE" == "production" && "$VALOR_LEIDO" =~ $CLAVE_PRUEBA_TURNSTILE ]]; then
      die 2 "Las claves de prueba de Turnstile están prohibidas en producción"
    fi
  fi
}
SECRETOS_SERVICIO=()
# Orden para cargar a mano una versión: sin eco y sin el salto de línea final.
consejo_rotacion() { # $1 nombre del secreto
  echo "read -rs VALOR; printf '%s' \"\$VALOR\" | gcloud secrets versions add $1 --project $PROYECTO --data-file=-; unset VALOR"
}
# Secreto de un tercero: se pide solo si falta; uno vigente no se pide ni se rota.
secreto_de_tercero() { # $1 variable de la aplicación
  local s
  s="$(nombre_secreto "$1")"
  revisar_secreto "$s"
  case "$ESTADO_SECRETO" in
    vigente) ok "$s ya existía (no se rota; para cambiarlo: $(consejo_rotacion "$s"))" ;;
    sin-versiones)
      leer_secreto "$1"
      printf '%s' "$VALOR_LEIDO" | agregar_version "$s"; unset VALOR_LEIDO
      ok "$s existía sin versiones: se le agregó una con el valor leído" ;;
    no-existe)
      leer_secreto "$1"
      printf '%s' "$VALOR_LEIDO" | crear_secreto "$s"; unset VALOR_LEIDO
      ok "$s creado" ;;
  esac
  SECRETOS_SERVICIO+=("$1=${s}:latest")
}
# En staging el secreto de avisos vigente pudo generarlo este script al azar: con él fallarían todos los
# avisos del proveedor. Se comprueba antes de crear secretos y de activar ManejoQRSimple.
if [[ -n "$MANEJOQR_URL" && "$AMBIENTE" == "staging" && "$WEBHOOK_CARGADO" -eq 0 ]]; then
  s="$(nombre_secreto PAYMENT_WEBHOOK_SECRET)"
  revisar_secreto "$s"
  [[ "$ESTADO_SECRETO" != "vigente" ]] || die 2 "$s ya tiene un valor, que pudo generar este script: no se activa ManejoQRSimple.
Cargue el del proveedor ($(consejo_rotacion "$s"))
y repita con --webhook-del-proveedor-cargado"
fi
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
[[ "$CON_ODOO" -eq 0 ]] || secreto_de_tercero ODOO_API_KEY
[[ -z "$TURNSTILE_SITE_KEY" ]] || secreto_de_tercero TURNSTILE_SECRET_KEY
if [[ -n "$MANEJOQR_URL" ]]; then
  secreto_de_tercero MANEJOQR_API_TOKEN
  secreto_de_tercero PAYMENT_WEBHOOK_SECRET
  [[ "$ESTADO_SECRETO" != "vigente" ]] || {
    echo "   ! $(nombre_secreto PAYMENT_WEBHOOK_SECRET) debe ser igual al secreto de avisos del proveedor; si no, los avisos fallan."
  }
fi
for par in "${SECRETOS_SERVICIO[@]}"; do
  s="${par#*=}"; s="${s%:latest}"
  ejecutar gcloud secrets add-iam-policy-binding "$s" --project "$PROYECTO" \
    --member "serviceAccount:${SA_EMAIL}" --role roles/secretmanager.secretAccessor --condition=None --quiet --format=none
done
ok "La SA de runtime lee solo sus ${#SECRETOS_SERVICIO[@]} secretos"

if [[ -n "$GRUPO_OPERADORES" ]]; then
  info "Operador: group:${GRUPO_OPERADORES} (sin owner/editor ni lectura de secretos)"
  for rol in roles/run.admin roles/logging.viewer roles/monitoring.viewer; do
    ejecutar gcloud projects add-iam-policy-binding "$PROYECTO" --member "group:${GRUPO_OPERADORES}" \
      --role "$rol" --condition=None --quiet --format=none
  done
  # Solo la clave de Odoo. Los secretos HMAC (token de pedido, revalidación y webhook de
  # pago) quedan fuera: quien escribe su versión conoce el valor y podría fabricar tokens
  # o firmar webhooks. Los rota el titular a mano; este script nunca rota uno vigente.
  SECRETOS_OPERADOR=()
  [[ "$CON_ODOO" -eq 1 ]] && SECRETOS_OPERADOR+=("$(nombre_secreto ODOO_API_KEY)")
  for s in "${SECRETOS_OPERADOR[@]}"; do
    ejecutar gcloud secrets add-iam-policy-binding "$s" --project "$PROYECTO" \
      --member "group:${GRUPO_OPERADORES}" --role roles/secretmanager.secretVersionAdder --condition=None --quiet --format=none
  done
  ok "Operador con run.admin, registros y métricas; agrega versiones, sin leerlas, solo a: ${SECRETOS_OPERADOR[*]:-ningún secreto}"
fi

info "Cloud Run (CR-01, CR-04, CR-08)"
VARS="APP_ENV=${AMBIENTE},PAYMENT_QR_EXPIRY_MINUTES=30"
# En producción la tasa viene siempre de Odoo: no se deja una tasa fija configurada.
[[ "$AMBIENTE" == "production" ]] || VARS+=",EXCHANGE_RATE_USD_BOB=6.96"
if [[ "$CON_ODOO" -eq 1 ]]; then
  VARS+=",COMMERCE_PROVIDER=odoo,ODOO_URL=${ODOO_URL},ODOO_DB=${ODOO_DB},ODOO_PROTOCOL=${ODOO_PROTOCOL}"
  VARS+=",ODOO_PRICELIST_ID=${ODOO_PRICELIST_ID},ODOO_CATEGORY_MODEL=${ODOO_CATEGORY_MODEL},EXCHANGE_RATE_SOURCE=odoo"
  [[ -z "$ODOO_SHIPPING_PRODUCT_ID" ]] || VARS+=",ODOO_SHIPPING_PRODUCT_ID=${ODOO_SHIPPING_PRODUCT_ID}"
  [[ "$ODOO_TRACK_STOCK" -eq 0 ]] || VARS+=",ODOO_TRACK_STOCK=true"
  [[ -z "$ODOO_LOGIN" ]] || VARS+=",ODOO_LOGIN=${ODOO_LOGIN}"
  [[ -z "$ODOO_COMPANY_ID" ]] || VARS+=",ODOO_COMPANY_ID=${ODOO_COMPANY_ID}"
  [[ -z "$ODOO_PUBLISHED_FIELD" ]] || VARS+=",ODOO_PUBLISHED_FIELD=${ODOO_PUBLISHED_FIELD}"
  [[ "$ODOO_EXTRA_IMAGES" -eq 0 ]] || VARS+=",ODOO_EXTRA_IMAGES=true"
else
  VARS+=",COMMERCE_PROVIDER=seed,EXCHANGE_RATE_SOURCE=fixed"
fi
[[ -z "$TURNSTILE_SITE_KEY" ]] || VARS+=",TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}"
[[ -z "$MANEJOQR_URL" ]] || VARS+=",PAYMENT_PROVIDER=manejoqr,MANEJOQR_API_URL=${MANEJOQR_URL}"
[[ -n "$SITE_URL" ]] && VARS+=",SITE_URL=${SITE_URL}"
SECRETOS_CSV="$(IFS=,; echo "${SECRETOS_SERVICIO[*]}")"
COMUNES=(--project "$PROYECTO" --region "$REGION" --service-account "$SA_EMAIL"
  --cpu 1 --memory 512Mi --concurrency 80 --timeout 60 --cpu-boost --execution-environment gen2
  --min-instances "$MIN_INST" --max-instances "$MAX_INST" --ingress all --quiet)
# Acceso público. En producción se desactiva la comprobación de IAM del invocador en lugar de
# dar el rol a `allUsers`: no exige una excepción de iam.allowedPolicyMemberDomains. Falla si la
# organización aplica run.managed.requireInvokerIam (docs/HOSTING-WALISUMA.md §4.4).
ACCESO_NUEVO=(--allow-unauthenticated) ACCESO_EXISTENTE=()
if [[ "$AMBIENTE" == "production" ]]; then
  ACCESO_NUEVO=(--no-invoker-iam-check) ACCESO_EXISTENTE=(--no-invoker-iam-check)
fi

if existe gcloud run services describe "$SERVICIO" --region "$REGION" --project "$PROYECTO"; then
  ejecutar gcloud run services update "$SERVICIO" "${COMUNES[@]}" "${ACCESO_EXISTENTE[@]}" --update-env-vars "$VARS" --update-secrets "$SECRETOS_CSV"
  ok "Servicio $SERVICIO actualizado (la imagen no cambia)"
else
  ejecutar gcloud run deploy "$SERVICIO" "${COMUNES[@]}" --image "$IMAGEN_PROVISIONAL" --port 8080 \
    --set-env-vars "$VARS" --set-secrets "$SECRETOS_CSV" "${ACCESO_NUEVO[@]}" --labels app=walisuma-site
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
# La lista de secretos difiere entre ambientes: la de producción no puede ir en la variable
# del repositorio, que es la de staging.
if [[ "$AMBIENTE" == "production" ]]; then
  DESTINO_VARS="   Estas dos, en el Environment «production» (no en el repositorio, que es de staging):"
else
  DESTINO_VARS="   También en el repositorio:"
fi
cat <<FIN

== Listo (${AMBIENTE}). Valores para GitHub → Settings → Secrets and variables → Actions → Variables:
   GCP_REGION=${REGION}
   ARTIFACT_REGISTRY_REPO=${REPO_AR}
   HEALTH_PATH=/health/
${DESTINO_VARS}
   CLOUD_RUN_SA_${ENV_MAYUS}=${SA_EMAIL}
   CLOUD_RUN_SECRETS (varias líneas):
$(for p in "${SECRETOS_SERVICIO[@]}"; do printf '     %s\n' "$p"; done)

== Siguiente paso: federación WIF y SA de despliegue (script del estándar):
   setup-oidc-gcp.sh --project ${PROYECTO} --owner AndresAlberdi --repo Walisuma-Site \\
     --ambiente $([[ "$AMBIENTE" == "staging" ]] && echo staging || echo "prod --modo A") --firebase hosting \\
     --sa-runtime ${SA_EMAIL} --secretos ${SECRETOS_LISTA%,}

   URL del servicio: ${URL}
FIN
# Lo que falta para vender: lo indicado en esta ejecución más lo que ya tenga el servicio, del que
# se leen solo los NOMBRES de las variables, nunca sus valores. En simulación, o si no se pueden
# leer, el aviso es condicional.
if [[ "$AMBIENTE" == "production" ]]; then
  NOMBRES_VARS="" LEIDAS=0
  if [[ "$SIMULAR" -eq 0 ]] && NOMBRES_VARS="$(gcloud run services describe "$SERVICIO" --region "$REGION" --project "$PROYECTO" \
      --format='value(spec.template.spec.containers[0].env[].name)' 2>/dev/null)"; then
    NOMBRES_VARS="$(tr -c 'A-Za-z0-9_' '\n' <<<"$NOMBRES_VARS")"
    # Todo servicio de este script tiene APP_ENV: sin ella, la lectura no sirve.
    ! grep -qx APP_ENV <<<"$NOMBRES_VARS" || LEIDAS=1
  fi
  tiene() { # $@ variables que el servicio debe tener
    local v
    for v in "$@"; do grep -qx "$v" <<<"$NOMBRES_VARS" || return 1; done
  }
  falta() { # $1 qué  $2 opción  $3 consecuencia
    if [[ "$LEIDAS" -eq 1 ]]; then
      echo "   ! FALTA PARA VENDER — $1: el servicio no lo tiene configurado y no se indicó $2."
    else
      echo "   ! Revisar — $1: En esta ejecución no se indicó $2; si no se configuró antes, falta para vender."
    fi
    echo "     $3"
  }
  [[ -n "$TURNSTILE_SITE_KEY" ]] || tiene TURNSTILE_SITE_KEY TURNSTILE_SECRET_KEY \
    || falta "anti-bot" "--turnstile-site-key" "Sin TURNSTILE_SITE_KEY y TURNSTILE_SECRET_KEY la aplicación rechaza la configuración de producción."
  if [[ -z "$MANEJOQR_URL" ]] && ! tiene PAYMENT_PROVIDER MANEJOQR_API_URL MANEJOQR_API_TOKEN PAYMENT_WEBHOOK_SECRET; then
    falta "pago" "--manejoqr-url" "Sin PAYMENT_PROVIDER la aplicación rechaza el pago simulado en producción (docs/PAGOS-QR.md)."
    echo "   ! PAYMENT_WEBHOOK_SECRET no se creó en esta ejecución: su valor lo define el proveedor de pago."
  fi
  # Opciones que no impiden vender: se avisa sin detenerse.
  revisar_opcion() { # $1 variable  $2 opción  $3 efecto de que falte
    if [[ "$LEIDAS" -eq 1 ]]; then
      echo "   ! El servicio no tiene $1 ($2): $3"
    else
      echo "   ! En esta ejecución no se indicó $2; si no se configuró antes: $3"
    fi
  }
  [[ -n "$ODOO_COMPANY_ID" ]] || tiene ODOO_COMPANY_ID || revisar_opcion ODOO_COMPANY_ID --odoo-company-id \
    "las consultas usan las compañías por omisión del usuario de integración, y la tasa de cambio puede ser la de otra compañía."
  [[ "$ODOO_EXTRA_IMAGES" -eq 1 ]] || tiene ODOO_EXTRA_IMAGES || revisar_opcion ODOO_EXTRA_IMAGES --odoo-extra-images \
    "la ficha de cada producto muestra solo la imagen principal, sin galería."
fi
