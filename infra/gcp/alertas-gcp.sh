#!/usr/bin/env bash
# ==============================================================================
# alertas-gcp.sh — Alertas de pagos y tarea diaria de walisuma.bo
# ==============================================================================
# Versión: 1.0 | Fecha: 2026-12-30
#
# Por omisión SOLO SIMULA. Trabaja por piezas, porque cada una se autoriza aparte:
#   alertas    Canales de correo, métrica `walisuma_aviso_pago_fallido` y tres políticas
#              de Cloud Monitoring sobre los registros ERROR del sitio con el campo `alerta`:
#                pago_revisar         dinero sin aplicar: avisa con el primero
#                cobro_por_verificar  avisa como máximo una vez por hora
#                aviso_pago_fallido   avisa con 4 o más en 30 minutos
#   vigilante  Vigilante externo (Healthchecks.io): canal webhook en la política
#              `pago_revisar`, que recibe la prueba semanal, y el secreto
#              `walisuma-vigilante-url` que usa la tarea diaria.
#   tarea      Cuenta de servicio sin roles de proyecto, variables del servicio y
#              tarea de Cloud Scheduler, todos los días a las 06:30 de La Paz.
#
# Los correos y las direcciones de aviso se leen de archivos FUERA del repositorio (es
# público) y nunca se muestran ni viajan en la línea de comandos.
#
# Uso:
#   infra/gcp/alertas-gcp.sh --project ID --ambiente staging|production
#       --pieza alertas|vigilante|tarea [--region us-east1] [--servicio walisuma-site]
#       [--correos-desde ARCHIVO] [--vigilante-desde ARCHIVO] [--renovar]
#       [--deshacer] [--aplicar [--si]]
#
#   --correos-desde    un correo por línea. Obligatorio la primera vez; después, sin él se
#                      conservan los que hay, y con él la lista queda exactamente así.
#   --vigilante-desde  dos líneas: semanal=URL y diaria=URL, de hc-ping.com.
#   --renovar          reemplaza las direcciones del vigilante que ya existan.
#   --deshacer         retira la pieza. El secreto del vigilante se conserva y se avisa.
#   --aplicar          escribe. Sin esta opción solo muestra el plan.
#   --si               no pide confirmación.
#
# Requisitos: gcloud (con el componente beta), python3 y curl.
# Códigos de salida: 0 ok · 2 uso · 3 prerrequisito ausente o recurso que no se pudo consultar.
# ==============================================================================
set -euo pipefail

SCRIPT_VERSION="1.0"
PROYECTO="" AMBIENTE="" PIEZA="" REGION="us-east1" SERVICIO="walisuma-site"
CORREOS="" VIGILANTE="" RENOVAR=0 DESHACER=0 SIMULAR=1 SI=0
METRICA="walisuma_aviso_pago_fallido"
SECRETO="walisuma-vigilante-url"
TAREA="walisuma-tarea-diaria"
SA_TAREA="tarea-diaria"
RUTA="/api/tareas/diaria/"

die() { echo "ERROR: $2" >&2; exit "$1"; }
info() { printf '\n== %s\n' "$*"; }
ok() { if [[ "$SIMULAR" -eq 1 ]]; then printf '   · %s (simulado)\n' "$*"; else printf '   ✓ %s\n' "$*"; fi; }
uso() { sed -n '/^# Uso:/,/^# Códigos/p' "$0" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROYECTO="${2:?}"; shift 2 ;;
    --ambiente) AMBIENTE="${2:?}"; shift 2 ;;
    --pieza) PIEZA="${2:?}"; shift 2 ;;
    --region) REGION="${2:?}"; shift 2 ;;
    --servicio) SERVICIO="${2:?}"; shift 2 ;;
    --correos-desde) CORREOS="${2:?}"; shift 2 ;;
    --vigilante-desde) VIGILANTE="${2:?}"; shift 2 ;;
    --renovar) RENOVAR=1; shift ;;
    --deshacer) DESHACER=1; shift ;;
    --aplicar) SIMULAR=0; shift ;;
    --si) SI=1; shift ;;
    --version) echo "$SCRIPT_VERSION"; exit 0 ;;
    -h|--help) uso; exit 0 ;;
    *) die 2 "Opción desconocida: $1 (use --help)" ;;
  esac
done

[[ "$PROYECTO" =~ ^[a-z][-a-z0-9]{4,28}[a-z0-9]$ ]] || die 2 "Falta --project o no es válido"
[[ "$AMBIENTE" == "staging" || "$AMBIENTE" == "production" ]] || die 2 "--ambiente debe ser staging o production"
[[ "$PIEZA" == "alertas" || "$PIEZA" == "vigilante" || "$PIEZA" == "tarea" ]] || die 2 "--pieza debe ser alertas, vigilante o tarea"
[[ "$REGION" =~ ^[a-z]+-[a-z]+[0-9]$ ]] || die 2 "Región no válida: $REGION"
[[ "$SERVICIO" =~ ^[a-z]([-a-z0-9]{0,47}[a-z0-9])?$ ]] || die 2 "Nombre de servicio no válido: $SERVICIO"
[[ -z "$CORREOS" || "$PIEZA" == "alertas" ]] || die 2 "--correos-desde solo vale con --pieza alertas"
[[ ( -z "$VIGILANTE" && "$RENOVAR" -eq 0 ) || "$PIEZA" == "vigilante" ]] || die 2 "--vigilante-desde y --renovar solo valen con --pieza vigilante"
[[ "$RENOVAR" -eq 0 || -n "$VIGILANTE" ]] || die 2 "--renovar requiere --vigilante-desde"
[[ "$DESHACER" -eq 0 || -z "$CORREOS$VIGILANTE" ]] || die 2 "--deshacer no recibe archivos"
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 && ! -t 0 ]]; then
  die 2 "Sin terminal no se puede pedir la confirmación: use --si para aplicar"
fi

for c in gcloud python3 curl; do command -v "$c" >/dev/null || die 3 "No se encontró $c"; done
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
exec 3>&1 # El plan de la simulación se ve siempre, aunque se descarte la salida de gcloud.

TMP="$(mktemp -d)"; chmod 700 "$TMP"
trap 'rm -rf "$TMP"' EXIT

# Los archivos con correos o direcciones no pueden estar en el repositorio, ni siquiera ignorados.
RAIZ="$(cd "$(dirname "$0")/../.." && pwd -P)"
leer_archivo() { # $1 archivo  $2 destino
  local real
  real="$(realpath -e -- "$1" 2>/dev/null)" || die 2 "No se pudo leer el archivo indicado"
  [[ "$real" != "$RAIZ"/* ]] || die 2 "El archivo está dentro del repositorio, que es público: guárdelo fuera"
  tr -d '\r' <"$real" | sed 's/[[:space:]]*$//; /^$/d' >"$2"
}
if [[ -n "$CORREOS" ]]; then
  leer_archivo "$CORREOS" "$TMP/correos"
  sort -fu -o "$TMP/correos" "$TMP/correos"
  [[ -s "$TMP/correos" ]] || die 2 "El archivo de correos está vacío"
  [[ "$(wc -l <"$TMP/correos")" -le 10 ]] || die 2 "Más de 10 correos: use un grupo"
  ! grep -qvE '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' "$TMP/correos" || die 2 "El archivo de correos tiene una línea que no es un correo"
fi
if [[ -n "$VIGILANTE" ]]; then
  leer_archivo "$VIGILANTE" "$TMP/vigilante"
  for k in semanal diaria; do
    grep -E "^$k=" "$TMP/vigilante" | cut -d= -f2- >"$TMP/$k" || true
    [[ "$(wc -l <"$TMP/$k")" -eq 1 ]] && grep -qxE 'https://hc-ping\.com/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' "$TMP/$k" \
      || die 2 "Falta $k=https://hc-ping.com/<uuid> en el archivo del vigilante, o no es válida"
  done
  ! cmp -s "$TMP/semanal" "$TMP/diaria" || die 2 "Las direcciones semanal y diaria deben ser de dos controles distintos"
fi

CUENTA="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | head -n1)"
[[ -n "$CUENTA" ]] || die 3 "gcloud no tiene una cuenta activa"
URL="$(gcloud run services describe "$SERVICIO" --region "$REGION" --project "$PROYECTO" --format='value(status.url)' 2>/dev/null)" \
  || die 3 "No se pudo consultar el servicio $SERVICIO en $PROYECTO"
[[ "$URL" =~ ^https://[a-z0-9.-]+$ ]] || die 3 "El servicio $SERVICIO no informó su dirección"

# 0 existe, 1 Google confirma que no existe. Cualquier otro fallo detiene el script.
existe() {
  local error intento
  for intento in 1 2 3; do
    if error="$("$@" 2>&1 >/dev/null)"; then return 0; fi
    if grep -q 'NOT_FOUND' <<<"$error"; then return 1; fi
    if [[ "$SIMULAR" -eq 1 ]] && grep -qE 'SERVICE_DISABLED|has not been used in project|is not enabled' <<<"$error"; then return 1; fi
    [[ "$intento" -eq 3 ]] || sleep "${ESPERA_REINTENTO:-10}"
  done
  echo "$error" >&2
  die 3 "No se pudo comprobar si el recurso existe. No se modificó; repita el script"
}
ejecutar() {
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] %s\n' "$*" >&3; return 0; fi
  "$@"
}
crear() { # Crea un recurso y devuelve su nombre.
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] %s\n' "$*" >&3; echo "projects/${PROYECTO}/simulado"; return 0; fi
  "$@" --format='value(name)'
}

# Recursos de Monitoring que creó este script, por su etiqueta `pieza`. Nunca toca los demás.
listar() { # $1 policies|channels
  local salida="$TMP/$1.json"
  if [[ "$1" == policies ]]; then gcloud monitoring policies list --project "$PROYECTO" --format=json >"$salida" 2>"$TMP/error"
  else gcloud beta monitoring channels list --project "$PROYECTO" --format=json >"$salida" 2>"$TMP/error"; fi \
    || { sed 's/[^[:space:]]*@[^[:space:]]*/(correo)/g' "$TMP/error" >&2; die 3 "No se pudo listar $1. No se modificó; repita el script"; }
}
nombres() { # $1 policies|channels  $2 pieza
  python3 -I -S - "$TMP/$1.json" "$2" <<'PY'
import json, sys
for x in json.load(open(sys.argv[1])):
    u = x.get("userLabels", {})
    if u.get("origen") == "walisuma-alertas" and u.get("pieza") == sys.argv[2]:
        print(x["name"])
PY
}
unico() { # Nombre del recurso con esa etiqueta, o vacío. Dos o más: no se adivina.
  local n; n="$(nombres "$1" "$2")"
  [[ "$(grep -c . <<<"$n")" -le 1 ]] || die 3 "Hay más de un recurso «$2» en $1: revíselo a mano"
  echo "$n"
}

cat <<RESUMEN

walisuma.bo · alertas v${SCRIPT_VERSION}
  Cuenta:    ${CUENTA}
  Proyecto:  ${PROYECTO}   Ambiente: ${AMBIENTE}   Servicio: ${SERVICIO} (${REGION})
  Pieza:     ${PIEZA}$([[ "$DESHACER" -eq 1 ]] && echo " · DESHACER")
  Modo:      $([[ "$SIMULAR" -eq 1 ]] && echo "SIMULACIÓN (no escribe)" || echo "APLICAR")
RESUMEN
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 ]]; then
  read -rp "¿Continuar? Escriba SI para aplicar: " r
  [[ "$r" == "SI" ]] || { echo "Cancelado."; exit 0; }
fi

FILTRO_BASE="resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${SERVICIO}\" AND severity=ERROR AND jsonPayload.alerta="
borrar_canal() { ejecutar gcloud beta monitoring channels delete "$1" --project "$PROYECTO" --quiet; }

# Escribe la política en un archivo. $1 pieza  $2 archivo  $3.. canales
escribir_politica() {
  local pieza="$1" archivo="$2"; shift 2
  python3 -I -S - "$pieza" "$AMBIENTE" "$FILTRO_BASE" "$METRICA" "$SERVICIO" "$@" >"$archivo" <<'PY'
import json, sys
pieza, ambiente, filtro, metrica, servicio, *canales = sys.argv[1:]
marca = "" if ambiente == "production" else "[%s] " % ambiente.upper()
campos = {c: "EXTRACT(jsonPayload.%s)" % c for c in ("ref", "proveedor", "tx", "motivo")}
datos = "\n".join("- %s: ${log.extracted_label.%s}" % (n, c) for n, c in
    (("Pedido", "ref"), ("Proveedor", "proveedor"), ("Transacción", "tx"), ("Motivo", "motivo")))
def registro(señal):
    return {"displayName": "Registro " + señal,
            "conditionMatchedLog": {"filter": filtro + json.dumps(señal), "labelExtractors": campos}}
P = {
 "pago-revisar": ("Pago por revisar",
    "Hay dinero recibido que no pudo confirmar un pedido.\n\n" + datos + "\n\n**Qué hacer:** abra el pedido en Odoo, lea la nota "
    "«REVISAR» y confirme o devuelva el pago. Si no hay pedido, ubique la transacción en el proveedor de pago.\n\n"
    "Si el motivo es `prueba_semanal`, es el control de los lunes: no hay nada que hacer.",
    registro("pago_revisar"), "300s"),
 "cobro-por-verificar": ("Cobro por verificar",
    "Un pedido tiene un cobro de un proveedor que ya no está configurado. **No prueba que haya dinero.**\n\n" + datos +
    "\n\n**Qué hacer:** verifique la transacción con ese proveedor. Se avisa como máximo una vez por hora: puede haber otros pedidos en el registro.",
    registro("cobro_por_verificar"), "3600s"),
 "aviso-pago-fallido": ("Avisos de pago que fallan",
    "En 30 minutos fallaron 4 o más avisos de pago válidos. Suele ser Odoo o el proveedor caído.\n\n"
    "**Qué hacer:** revise que Odoo responda. El proveedor reintenta; si el corte dura, revise los pagos de ese lapso.",
    {"displayName": "4 o más en 30 minutos", "conditionThreshold": {
        "filter": 'metric.type="logging.googleapis.com/user/%s" AND resource.type="cloud_run_revision" AND resource.labels.service_name="%s"' % (metrica, servicio),
        "comparison": "COMPARISON_GT", "thresholdValue": 3, "duration": "0s", "trigger": {"count": 1},
        "aggregations": [{"alignmentPeriod": "1800s", "perSeriesAligner": "ALIGN_DELTA", "crossSeriesReducer": "REDUCE_SUM"}]}}, None),
}
nombre, texto, condicion, pausa = P[pieza]
estrategia = {"autoClose": "1800s"}
if pausa:
    estrategia["notificationRateLimit"] = {"period": pausa}
print(json.dumps({"displayName": marca + nombre + " — walisuma.bo", "enabled": True, "combiner": "OR", "conditions": [condicion],
    "documentation": {"content": texto, "mimeType": "text/markdown"}, "alertStrategy": estrategia,
    "notificationChannels": canales, "userLabels": {"origen": "walisuma-alertas", "pieza": pieza}}, ensure_ascii=False, indent=1))
PY
}
guardar_politica() { # $1 pieza  $2.. canales
  local pieza="$1" actual intento; shift
  escribir_politica "$pieza" "$TMP/$pieza.json" "$@"
  actual="$(unico policies "$pieza")"
  if [[ -n "$actual" ]]; then
    ejecutar gcloud monitoring policies update "$actual" --policy-from-file "$TMP/$pieza.json" --project "$PROYECTO" --quiet >/dev/null
  else
    # Una métrica recién creada tarda en estar disponible para la política.
    for intento in 1 2 3 4 5 6; do
      if ejecutar gcloud monitoring policies create --policy-from-file "$TMP/$pieza.json" --project "$PROYECTO" --quiet >/dev/null 2>"$TMP/error"; then break; fi
      if [[ "$intento" -eq 6 ]] || ! grep -qiE 'Cannot find metric|NOT_FOUND' "$TMP/error"; then
        cat "$TMP/error" >&2; die 3 "No se pudo crear la política «$pieza». Repita el script: continúa donde quedó"
      fi
      sleep "${ESPERA_REINTENTO:-10}"
    done
  fi
  ok "Política $pieza"
}

# ------------------------------------------------------------------ alertas ---
aplicar_alertas() {
  local correo nombre canales=() sobran=() webhook
  listar channels; listar policies
  info "Canales de correo"
  python3 -I -S - "$TMP/channels.json" >"$TMP/actuales" <<'PY'
import json, sys
for x in json.load(open(sys.argv[1])):
    u = x.get("userLabels", {})
    if u.get("origen") == "walisuma-alertas" and u.get("pieza") == "correo":
        print(x["name"], x["labels"]["email_address"])
PY
  if [[ -z "$CORREOS" ]]; then
    [[ -s "$TMP/actuales" ]] || die 2 "Todavía no hay destinatarios: indique --correos-desde"
    cut -d' ' -f2 "$TMP/actuales" >"$TMP/correos"
  fi
  while read -r correo; do
    nombre="$(awk -v c="${correo,,}" 'tolower($2)==c {print $1; exit}' "$TMP/actuales")"
    if [[ -z "$nombre" ]]; then
      python3 -I -S -c 'import json,sys; print(json.dumps({"type":"email","displayName":"Alertas walisuma.bo","enabled":True,"labels":{"email_address":sys.stdin.read().strip()},"userLabels":{"origen":"walisuma-alertas","pieza":"correo"}}))' \
        <<<"$correo" >"$TMP/canal.json"
      nombre="$(crear gcloud beta monitoring channels create --channel-content-from-file "$TMP/canal.json" --project "$PROYECTO" --quiet)"
    fi
    canales+=("$nombre")
  done <"$TMP/correos"
  while read -r nombre _; do
    [[ " ${canales[*]} " == *" $nombre "* ]] || sobran+=("$nombre")
  done <"$TMP/actuales"
  ok "${#canales[@]} destinatarios"

  info "Métrica de avisos de pago fallidos"
  local descripcion="Avisos de pago con firma válida que terminaron en error" filtro="${FILTRO_BASE}\"aviso_pago_fallido\"" accion=create
  if existe gcloud logging metrics describe "$METRICA" --project "$PROYECTO"; then accion=update; fi
  ejecutar gcloud logging metrics "$accion" "$METRICA" --description "$descripcion" --log-filter "$filtro" --project "$PROYECTO" --quiet
  ok "$METRICA"

  info "Políticas"
  webhook="$(unico channels vigilante)"
  guardar_politica pago-revisar "${canales[@]}" ${webhook:+"$webhook"}
  guardar_politica cobro-por-verificar "${canales[@]}"
  guardar_politica aviso-pago-fallido "${canales[@]}"
  # Al final: un canal en uso no se puede borrar.
  for nombre in ${sobran[@]+"${sobran[@]}"}; do borrar_canal "$nombre"; done
  [[ ${#sobran[@]} -eq 0 ]] || ok "${#sobran[@]} destinatarios retirados"
}
deshacer_alertas() {
  local p n
  listar policies; listar channels
  [[ -z "$(unico channels vigilante)" ]] || die 2 "Primero deshaga la pieza vigilante"
  info "Retirar políticas, métrica y canales de correo"
  for p in pago-revisar cobro-por-verificar aviso-pago-fallido; do
    for n in $(nombres policies "$p"); do ejecutar gcloud monitoring policies delete "$n" --project "$PROYECTO" --quiet; done
  done
  if existe gcloud logging metrics describe "$METRICA" --project "$PROYECTO"; then
    ejecutar gcloud logging metrics delete "$METRICA" --project "$PROYECTO" --quiet
  fi
  for n in $(nombres channels correo); do borrar_canal "$n"; done
  ok "Alertas retiradas"
}

# ---------------------------------------------------------------- vigilante ---
SA_RUNTIME="walisuma-site-run@${PROYECTO}.iam.gserviceaccount.com"
aplicar_vigilante() {
  local politica viejo nuevo versiones
  listar channels; listar policies
  politica="$(unico policies pago-revisar)"
  [[ -n "$politica" ]] || die 2 "Primero aplique la pieza alertas"
  viejo="$(unico channels vigilante)"
  if existe gcloud secrets describe "$SECRETO" --project "$PROYECTO"; then
    versiones="$(gcloud secrets versions list "$SECRETO" --project "$PROYECTO" --filter='state=ENABLED' --format='value(name)' --limit 1 2>/dev/null)" \
      || die 3 "No se pudieron consultar las versiones de $SECRETO. No se modificó"
  else
    versiones="sin_secreto"
  fi
  if [[ -z "$VIGILANTE" && ( -z "$viejo" || -z "$versiones" || "$versiones" == sin_secreto ) ]]; then
    die 2 "Faltan las direcciones del vigilante: indique --vigilante-desde"
  fi

  info "Canal de la prueba semanal"
  if [[ -z "$viejo" || "$RENOVAR" -eq 1 ]]; then
    python3 -I -S -c 'import json,sys; print(json.dumps({"type":"webhook_tokenauth","displayName":"Prueba semanal walisuma.bo","enabled":True,"labels":{"url":sys.stdin.read().strip()},"userLabels":{"origen":"walisuma-alertas","pieza":"vigilante"}}))' \
      <"$TMP/semanal" >"$TMP/canal.json"
    nuevo="$(crear gcloud beta monitoring channels create --channel-content-from-file "$TMP/canal.json" --project "$PROYECTO" --quiet)"
    ejecutar gcloud monitoring policies update "$politica" --add-notification-channels "$nuevo" --project "$PROYECTO" --quiet >/dev/null
    if [[ -n "$viejo" ]]; then
      ejecutar gcloud monitoring policies update "$politica" --remove-notification-channels "$viejo" --project "$PROYECTO" --quiet >/dev/null
      borrar_canal "$viejo"
    fi
  else
    # Repara una corrida que se cortó entre crear el canal y enlazarlo. Enlazar otra vez no lo duplica.
    grep -qF "\"$viejo\"" "$TMP/policies.json" \
      || ejecutar gcloud monitoring policies update "$politica" --add-notification-channels "$viejo" --project "$PROYECTO" --quiet >/dev/null
  fi
  ok "Canal enlazado a la política pago-revisar"

  info "Secreto del vigilante diario"
  if [[ "$versiones" == sin_secreto ]]; then
    ejecutar gcloud secrets create "$SECRETO" --replication-policy automatic --project "$PROYECTO" --quiet
  fi
  if [[ -z "$versiones" || "$versiones" == sin_secreto || "$RENOVAR" -eq 1 ]]; then
    tr -d '\n' <"$TMP/diaria" >"$TMP/valor"
    ejecutar gcloud secrets versions add "$SECRETO" --data-file "$TMP/valor" --project "$PROYECTO" --quiet
  fi
  ejecutar gcloud secrets add-iam-policy-binding "$SECRETO" --member "serviceAccount:${SA_RUNTIME}" \
    --role roles/secretmanager.secretAccessor --project "$PROYECTO" --quiet >/dev/null
  ok "$SECRETO, legible solo por la cuenta del sitio"
}
deshacer_vigilante() {
  local canal politica
  if existe gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO"; then die 2 "Primero deshaga la pieza tarea"; fi
  listar channels; listar policies
  info "Retirar el canal de la prueba semanal"
  canal="$(unico channels vigilante)"; politica="$(unico policies pago-revisar)"
  if [[ -n "$canal" ]]; then
    [[ -z "$politica" ]] || ejecutar gcloud monitoring policies update "$politica" --remove-notification-channels "$canal" --project "$PROYECTO" --quiet >/dev/null
    borrar_canal "$canal"
  fi
  ok "Canal retirado. El secreto $SECRETO se conserva; los controles se pausan en Healthchecks.io"
}

# -------------------------------------------------------------------- tarea ---
CUENTA_TAREA="${SA_TAREA}@${PROYECTO}.iam.gserviceaccount.com"
aplicar_tarea() {
  local codigo intento accion=create
  existe gcloud secrets describe "$SECRETO" --project "$PROYECTO" || die 2 "Primero aplique la pieza vigilante"
  info "Cuenta de servicio de la tarea (sin roles)"
  ejecutar gcloud services enable cloudscheduler.googleapis.com --project "$PROYECTO" --quiet
  if ! existe gcloud iam service-accounts describe "$CUENTA_TAREA" --project "$PROYECTO"; then
    ejecutar gcloud iam service-accounts create "$SA_TAREA" --display-name "Tarea diaria de walisuma.bo" --project "$PROYECTO" --quiet
  fi
  ok "$CUENTA_TAREA"

  info "Variables del servicio (crea una revisión nueva)"
  ejecutar gcloud run services update "$SERVICIO" --region "$REGION" --project "$PROYECTO" --quiet \
    --update-env-vars "TAREAS_AUDIENCIA=${URL},TAREAS_CUENTA=${CUENTA_TAREA}" --update-secrets "VIGILANTE_URL=${SECRETO}:latest"
  # Sin token la ruta debe rechazar. Si no existe (404) o acepta (2xx), no se programa nada.
  if [[ "$SIMULAR" -eq 0 ]]; then
    for intento in 1 2 3; do
      codigo="$(curl -s -o /dev/null -m 30 -w '%{http_code}' -X POST "${URL}${RUTA}" || true)"
      [[ "$codigo" != 401 && "$codigo" != 403 ]] || break
      [[ "$intento" -eq 3 ]] || sleep "${ESPERA_REINTENTO:-10}"
    done
    [[ "$codigo" == 401 || "$codigo" == 403 ]] \
      || die 3 "La ruta ${RUTA} respondió ${codigo} sin token, y debía rechazar con 401 o 403. No se creó la tarea; para quitar lo ya hecho use --deshacer"
  fi
  ok "La ruta rechaza llamadas sin token"

  info "Cloud Scheduler"
  if existe gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO"; then accion=update; fi
  ejecutar gcloud scheduler jobs "$accion" http "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet \
    --schedule "30 6 * * *" --time-zone "America/La_Paz" --uri "${URL}${RUTA}" --http-method POST \
    --oidc-service-account-email "$CUENTA_TAREA" --oidc-token-audience "$URL" \
    --attempt-deadline 300s --max-retry-attempts 2 --min-backoff 60s
  ok "$TAREA: todos los días a las 06:30 de La Paz"
}
deshacer_tarea() {
  info "Retirar la tarea diaria"
  if existe gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO"; then
    ejecutar gcloud scheduler jobs delete "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet
  fi
  ejecutar gcloud run services update "$SERVICIO" --region "$REGION" --project "$PROYECTO" --quiet \
    --remove-env-vars TAREAS_AUDIENCIA,TAREAS_CUENTA --remove-secrets VIGILANTE_URL
  if existe gcloud iam service-accounts describe "$CUENTA_TAREA" --project "$PROYECTO"; then
    ejecutar gcloud iam service-accounts delete "$CUENTA_TAREA" --project "$PROYECTO" --quiet
  fi
  ok "Tarea, variables y cuenta retiradas"
}

if [[ "$DESHACER" -eq 1 ]]; then "deshacer_${PIEZA}"; else "aplicar_${PIEZA}"; fi
[[ "$SIMULAR" -eq 0 ]] || printf '\nSimulación: no se escribió nada. Para aplicar, agregue --aplicar.\n'
