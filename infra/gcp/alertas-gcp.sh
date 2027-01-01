#!/usr/bin/env bash
# ==============================================================================
# alertas-gcp.sh — Alertas de pagos y de seguridad, y tarea diaria de walisuma.bo
# ==============================================================================
# Versión: 1.3 | Fecha: 2027-01-01
#
# Por omisión SOLO SIMULA. Trabaja por piezas, porque cada una se autoriza aparte:
#   alertas    Canales de correo, métrica `walisuma_aviso_pago_fallido` y cinco políticas
#              de Cloud Monitoring sobre los registros ERROR del sitio con el campo `alerta`:
#                pago_revisar         dinero sin aplicar: avisa con el primero
#                  · su motivo sin_registrar se repite en cada consulta mientras Odoo no
#                    guarde notas: va en otra política, cada 90 minutos como máximo, para
#                    que no agote los 20 avisos diarios de la primera
#                cobro_por_verificar  avisa como máximo una vez por hora
#                aviso_pago_fallido   avisa con 4 o más en 30 minutos
#                tope_pedidos         el sitio no recibe pedidos nuevos: una vez por hora como máximo
#   vigilante  Vigilante externo (Healthchecks.io): una política propia que solo ve la
#              prueba semanal y la envía por webhook, sin datos de pagos, y el secreto
#              `walisuma-vigilante-url` que usa la tarea diaria.
#   tarea      Cuenta de servicio sin roles de proyecto, variables del servicio y
#              tarea de Cloud Scheduler, todos los días a las 06:30 de La Paz.
#   seguridad  Tres políticas sobre los registros de auditoría (Admin Activity) del proyecto,
#              con los mismos canales de correo de `alertas`, que debe estar aplicada:
#                permisos-cambiados  permisos, claves de cuentas de servicio y proveedores WIF
#                secretos-cambiados  versiones y secretos de Secret Manager
#                servicio-cambiado   borrado de un servicio de Cloud Run, o cambio que no hizo
#                                    la cuenta del pipeline
#              Volver a aplicar `alertas` pone al día sus destinatarios.
#
# Los correos y las direcciones de aviso se leen de archivos FUERA del repositorio (es
# público) y nunca se muestran ni viajan en la línea de comandos.
#
# Uso:
#   infra/gcp/alertas-gcp.sh --project ID --ambiente staging|production
#       --pieza alertas|vigilante|tarea|seguridad [--region us-east1] [--servicio walisuma-site]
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

SCRIPT_VERSION="1.3"
PROYECTO="" AMBIENTE="" PIEZA="" REGION="us-east1" SERVICIO="walisuma-site"
CORREOS="" VIGILANTE="" RENOVAR=0 DESHACER=0 SIMULAR=1 SI=0
METRICA="walisuma_aviso_pago_fallido"
SECRETO="walisuma-vigilante-url"
TAREA="walisuma-tarea-diaria"
SA_TAREA="tarea-diaria"
RUTA="/api/tareas/diaria/"
POLITICAS_SEGURIDAD=(permisos-cambiados secretos-cambiados servicio-cambiado)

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
[[ "$PIEZA" =~ ^(alertas|vigilante|tarea|seguridad)$ ]] || die 2 "--pieza debe ser alertas, vigilante, tarea o seguridad"
[[ "$REGION" =~ ^[a-z]+-[a-z]+[0-9]$ ]] || die 2 "Región no válida: $REGION"
[[ "$SERVICIO" =~ ^[a-z]([-a-z0-9]{0,47}[a-z0-9])?$ ]] || die 2 "Nombre de servicio no válido: $SERVICIO"
[[ -z "$CORREOS" || "$PIEZA" == "alertas" ]] || die 2 "--correos-desde solo vale con --pieza alertas"
[[ ( -z "$VIGILANTE" && "$RENOVAR" -eq 0 ) || "$PIEZA" == "vigilante" ]] || die 2 "--vigilante-desde y --renovar solo valen con --pieza vigilante"
[[ "$RENOVAR" -eq 0 || -n "$VIGILANTE" ]] || die 2 "--renovar requiere --vigilante-desde"
[[ "$DESHACER" -eq 0 || -z "$CORREOS$VIGILANTE" ]] || die 2 "--deshacer no recibe archivos"
if [[ "$SI" -eq 0 && "$SIMULAR" -eq 0 && ! -t 0 ]]; then
  die 2 "Sin terminal no se puede pedir la confirmación: use --si para aplicar"
fi

for c in gcloud python3 curl git; do command -v "$c" >/dev/null || die 3 "No se encontró $c"; done
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
# gcloud copia lo que imprime a sus registros locales, incluidos los correos de los canales.
export CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1
# El par proyecto y ambiente sale del manifiesto: así no se crean en producción alertas de staging.
MANIFIESTO="$(dirname "${BASH_SOURCE[0]}")/../../.devsecops.yml"
ESPERADO="$(python3 -I -S - "$MANIFIESTO" "$AMBIENTE" <<'PY'
import re, sys
try: lineas = open(sys.argv[1], encoding="utf-8").read().splitlines()
except OSError: sys.exit(0)
hallados, nivel, dentro = set(), None, False
for l in lineas:
    l = l.split(" #")[0].rstrip()
    if not l.strip() or l.lstrip().startswith("#"): continue
    sangria = len(l) - len(l.lstrip())
    if dentro and sangria <= nivel: dentro = False
    if re.fullmatch(r"\s*%s:" % re.escape(sys.argv[2]), l): dentro, nivel = True, sangria
    m = re.fullmatch(r"""\s*proyecto:\s*["']?([-a-z0-9]+)["']?""", l)
    if dentro and m: hallados.add(m.group(1))
if len(hallados) == 1: print(hallados.pop())
PY
)"
[[ -n "$ESPERADO" ]] || die 2 "No se encontró un único proyecto para $AMBIENTE en .devsecops.yml"
[[ "$PROYECTO" == "$ESPERADO" ]] || die 2 "El proyecto $PROYECTO no es el de $AMBIENTE en .devsecops.yml ($ESPERADO)"
exec 3>&1 # El plan de la simulación se ve siempre, aunque se descarte la salida de gcloud.

TMP="$(mktemp -d)"; chmod 700 "$TMP"
trap 'rm -rf "$TMP"' EXIT

# Quita correos y direcciones de aviso de los mensajes de error.
limpiar() { sed -E 's/[^[:space:]"]+@[^[:space:]"]+/(correo)/g; s#https://hc-ping\.com[^[:space:]"]*#(dirección de aviso)#g'; }

# Los archivos con correos o direcciones no pueden estar en ningún repositorio, ni siquiera ignorados.
leer_archivo() { # $1 archivo  $2 destino
  local real
  real="$(realpath -e -- "$1" 2>/dev/null)" || die 2 "No se pudo leer el archivo indicado"
  ! git -C "$(dirname "$real")" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || die 2 "El archivo está dentro de un repositorio, y este es público: guárdelo fuera"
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
    # Con la API de Scheduler apagada no hay tarea. Las demás consultas solo lo admiten al simular.
    if [[ "$SIMULAR" -eq 1 || "$*" == "gcloud scheduler jobs describe "* ]] && grep -qE 'SERVICE_DISABLED|has not been used in project|is not enabled' <<<"$error"; then return 1; fi
    [[ "$intento" -eq 3 ]] || sleep "${ESPERA_REINTENTO:-10}"
  done
  limpiar <<<"$error" >&2
  die 3 "No se pudo comprobar si el recurso existe. Se detuvo aquí; repita el script: continúa donde quedó"
}
ejecutar() {
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] %s\n' "$*" >&3; return 0; fi
  correr "$@"
}
correr() { # Ejecuta y, si gcloud escribe algo por stderr, lo muestra sin datos.
  local rc=0
  "$@" 2>"$TMP/stderr" || rc=$?
  limpiar <"$TMP/stderr" >&2
  return "$rc"
}
crear() { # Crea un recurso y devuelve su nombre.
  if [[ "$SIMULAR" -eq 1 ]]; then printf '   [simulación] %s\n' "$*" >&3; echo "projects/${PROYECTO}/simulado"; return 0; fi
  correr "$@" --format='value(name)'
}

# Lo que no es de Monitoring se reconoce por una marca, en su descripción o en una etiqueta.
MARCA="Creada por alertas-gcp.sh"
marca() { # $1 qué es  $2 marca esperada  $3.. comando que la lee
  local que="$1" esperada="$2" leida; shift 2
  leida="$("$@" 2>/dev/null)" || die 3 "No se pudo leer: ${que}. Se detuvo aquí; repita el script"
  [[ "$leida" == *"$esperada" ]] || die 2 "Ya existe ${que} y no la creó este script: revísela a mano"
}
# Cada una responde si el recurso existe, y se detiene si existe pero es ajeno.
hay_metrica() {
  existe gcloud logging metrics describe "$METRICA" --project "$PROYECTO" || return 1
  marca "la métrica $METRICA" "$MARCA" gcloud logging metrics describe "$METRICA" --project "$PROYECTO" --format='value(description)'
}
hay_secreto() {
  existe gcloud secrets describe "$SECRETO" --project "$PROYECTO" || return 1
  marca "la entrada $SECRETO de Secret Manager" walisuma-alertas gcloud secrets describe "$SECRETO" --project "$PROYECTO" --format='value(labels.origen)'
}
hay_tarea() {
  existe gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO" || return 1
  marca "la tarea $TAREA" "$MARCA" gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO" --format='value(description)'
}
hay_cuenta() {
  existe gcloud iam service-accounts describe "$CUENTA_TAREA" --project "$PROYECTO" || return 1
  marca "la cuenta ${SA_TAREA}@" "$MARCA" gcloud iam service-accounts describe "$CUENTA_TAREA" --project "$PROYECTO" --format='value(description)'
}

# Recursos de Monitoring que creó este script, por su etiqueta `pieza`. Nunca toca los demás.
listar() { # $1 policies|channels
  local salida="$TMP/$1.json"
  if [[ "$1" == policies ]]; then gcloud monitoring policies list --project "$PROYECTO" --format=json >"$salida" 2>"$TMP/error"
  else gcloud beta monitoring channels list --project "$PROYECTO" --format=json >"$salida" 2>"$TMP/error"; fi \
    || { limpiar <"$TMP/error" >&2; die 3 "No se pudo listar $1. No se modificó; repita el script"; }
  python3 -I -S -c 'import json,sys; assert isinstance(json.load(open(sys.argv[1])), list)' "$salida" 2>/dev/null \
    || die 3 "Google no devolvió una lista válida de $1. No se modificó"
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
  Cuenta:    ${CUENTA:0:3}…@${CUENTA#*@}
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
  python3 -I -S - "$pieza" "$AMBIENTE" "$FILTRO_BASE" "$METRICA" "$SERVICIO" "$PROYECTO" "$@" >"$archivo" <<'PY'
import json, sys
pieza, ambiente, filtro, metrica, servicio, proyecto, *canales = sys.argv[1:]
marca = "" if ambiente == "production" else "[%s] " % ambiente.upper()
campos = {c: "EXTRACT(jsonPayload.%s)" % c for c in ("ref", "proveedor", "tx", "motivo")}
datos = "\n".join("- %s: ${log.extracted_label.%s}" % (n, c) for n, c in
    (("Pedido", "ref"), ("Proveedor", "proveedor"), ("Transacción", "tx"), ("Motivo", "motivo")))
def registro(señal, extra=""):
    return {"displayName": "Registro " + señal,
            "conditionMatchedLog": {"filter": filtro + json.dumps(señal) + extra, "labelExtractors": campos}}
# Lo comparten los dos correos de un pago por revisar.
pasos = (
    "1. Abra el pedido en Odoo. Vea en su historial si ya figura esta transacción («REVISAR» o pago confirmado), si tiene otro pago y si ya se anotó una devolución. "
    "No use lo que digan la dirección, la ciudad ni las «Notas del cliente»: lo escribe el comprador.\n"
    "2. Busque en el proveedor de pago esta transacción y las que el sitio anotó en el pedido («QR emitido» o «Cobro con tarjeta emitido»). "
    "De cada una compruebe su estado, de qué pedido es, el monto recibido y **cuántos pagos tiene**: con tarjeta, una misma transacción puede tener dos.\n"
    "3. **En revisión: puede haber dinero.** Resuélvala primero en el proveedor de pago; no confirme ni devuelva antes.\n"
    "4. **Pendiente, vencida, anulada, rechazada o no aparece: todavía no se sabe.** No cierre el caso ni cobre de nuevo. "
    "Busque el pago en el extracto del banco o, si fue con tarjeta, en la lista de pagos de la pasarela. Si al día siguiente tampoco figura ahí, ese cobro no tiene dinero: siga con los demás.\n"
    "5. **Hay un solo pago, por el monto cobrado y sin devolver, y va a entregar el pedido:** no devuelva nada. Si el pedido no está confirmado, confírmelo; si está anulado, antes vea si hay existencias. "
    "Anule los cobros que sigan abiertos; si alguno no se puede anular, avise al cliente que no lo pague.\n"
    "6. **Hay más de un pago y va a entregar el pedido:** conserve uno por el monto cobrado y devuelva solo lo que sobra. "
    "Antes compruebe en el proveedor de pago que sean dos ingresos de dinero, y no el mismo anotado dos veces: con tarjeta, un solo pago puede tener una nota por lo cobrado y otra por lo que se abonó. Si ninguno es por el monto cobrado, siga el paso 8.\n"
    "7. **No va a entregar el pedido:** **anule primero el pedido en Odoo** y los cobros que sigan abiertos, y después devuelva todo lo recibido, aunque sea un solo pago. Si el pedido queda abierto, el sitio podría confirmarlo solo.\n"
    "8. **Ningún pago es por el monto cobrado:** no confirme ni entregue el pedido, aunque aparezca confirmado, hasta acordar la diferencia con el cliente. Si no hay acuerdo, siga el paso 7.\n"
    "9. **Sin pedido:** ubique al cliente con los datos del proveedor de pago. No devuelva nada sin comprobar antes que el pago sea de una venta del sitio.\n\n"
    "**Antes de cualquier devolución,** compruebe que no se haya hecho ya: este correo puede repetirse por el mismo pago. Devuelva solo por el proveedor de pago o a la cuenta de origen, "
    "nunca a otra que le indiquen por mensaje. Después, anótela con el número de transacción en el pedido o, si no hay, donde la vea todo el equipo.\n\n")
# Registros de auditoría. Los nombres de método se comparan exactos (`=`), nunca por fragmento.
auditoria = 'logName="projects/%s/logs/cloudaudit.googleapis.com%%2Factivity" AND ' % proyecto
def metodos(*nombres):
    return "protoPayload.methodName=(%s)" % " OR ".join(json.dumps(n) for n in nombres)
secretos = "google.cloud.secretmanager.v1.SecretManagerService."
proveedores = "google.iam.v1.WorkloadIdentityPools."
pipeline = "deploy-%s@%s.iam.gserviceaccount.com" % (ambiente, proyecto)
def cambio(titulo, que_paso, filtro_cambio):
    texto = (que_paso + "\n\n- Qué se hizo: ${log.extracted_label.metodo}\n- Sobre qué: ${log.extracted_label.recurso}\n"
        "- Cuenta: ${log.extracted_label.cuenta}\n\n"
        "El aviso llega también si alguien lo intentó y no lo logró.\n\n"
        "**Si alguien del equipo hizo este cambio,** no hay que hacer nada.\n\n"
        "**Si nadie lo reconoce:** no borre nada. Avise de inmediato al equipo técnico y al titular del proyecto, "
        "y pídales que lo revisen en el Explorador de registros de Google Cloud.\n\n"
        "**Puede haber más cambios que el de este correo:** se avisa como máximo una vez cada 5 minutos y el correo muestra uno solo. "
        "El equipo técnico debe revisar en el Explorador de registros todos los de ese momento.")
    extraer = {"metodo": "methodName", "recurso": "resourceName", "cuenta": "authenticationInfo.principalEmail"}
    return (titulo, texto, {"displayName": titulo, "conditionMatchedLog": {"filter": auditoria + filtro_cambio,
        "labelExtractors": {k: "EXTRACT(protoPayload.%s)" % v for k, v in extraer.items()}}}, "300s")
P = {
 "permisos-cambiados": cambio("Cambio de permisos o de accesos",
    "Se cambió quién puede entrar o actuar en Google Cloud: permisos, una clave de una cuenta de servicio o el acceso desde GitHub.",
    metodos("SetIamPolicy", "cloudresourcemanager.v1.projects.setIamPolicy", "cloudresourcemanager.v3.projects.setIamPolicy",
        "google.cloud.run.v1.Services.SetIamPolicy", "google.cloud.run.v2.Services.SetIamPolicy", secretos + "SetIamPolicy",
        "google.iam.admin.v1.SetIAMPolicy", "google.iam.admin.v1.UpdateRole",
        "google.iam.admin.v1.CreateServiceAccountKey", "google.iam.admin.v1.UploadServiceAccountKey",
        proveedores + "CreateWorkloadIdentityPoolProvider", proveedores + "UpdateWorkloadIdentityPoolProvider")),
 "secretos-cambiados": cambio("Cambio en las claves guardadas",
    "Se agregó, habilitó, deshabilitó, destruyó o eliminó una clave guardada del sitio (Secret Manager).",
    metodos(*(secretos + m for m in ("AddSecretVersion", "EnableSecretVersion", "DisableSecretVersion", "DestroySecretVersion", "DeleteSecret")))),
 # Sin restringir por servicio: el formato del recurso en la API v2 no se ha visto en los registros.
 "servicio-cambiado": cambio("Sitio eliminado o cambiado a mano",
    "Se eliminó el sitio en Google Cloud (Cloud Run), o se cambió su configuración sin pasar por la publicación automática.",
    "(%s OR (%s AND NOT protoPayload.authenticationInfo.principalEmail=%s))" % (
        metodos("google.cloud.run.v1.Services.DeleteService", "google.cloud.run.v2.Services.DeleteService"),
        metodos("google.cloud.run.v1.Services.ReplaceService", "google.cloud.run.v2.Services.UpdateService"),
        json.dumps(pipeline))),
 "pago-revisar": ("Pago por revisar",
    "Un pago no pudo confirmar su pedido. **Casi siempre ya hay dinero recibido.**\n\n" + datos + "\n\n**Qué pasó, según el motivo**\n\n"
    "- `monto_distinto`: lo recibido no es lo cobrado, el proveedor tiene el pago en revisión o no informó el monto. Con tarjeta también sale si una transacción tiene más de un pago, aunque cada uno sea por el monto cobrado: en Odoo, cada pago lleva su propia nota con su monto.\n"
    "- `orden_anulada`: el pedido está anulado y tiene un pago, recibido o en revisión.\n"
    "- `orden_ya_confirmada`: el pedido ya estaba confirmado y este pago no estaba anotado. Puede ser un segundo pago, o el mismo con que se confirmó.\n"
    "- `no_vigente`: hay un pago, recibido o en revisión, de un cobro que no es el último que emitió el sitio. El pedido puede seguir sin confirmar.\n"
    "- `orden_inexistente`: el sitio no encontró el pedido de este pago. No hay nota en Odoo: **este aviso es su único rastro en el sitio.** Con tarjeta se avisa los tres primeros días y después cada martes, hasta 30 días después del pago, **aunque ya lo haya resuelto**.\n"
    "- `prueba_semanal`: es el control de los lunes. No hay nada que hacer.\n\n"
    "**Qué hacer**\n\n" + pasos +
    "**Puede haber más pagos:** se avisa como máximo una vez cada 5 minutos y el correo muestra uno solo. Los que tienen pedido llevan la nota «REVISAR» en Odoo; "
    "los que no, solo están en el registro. Pida al equipo técnico la lista completa: están en el Explorador de registros de Google Cloud, como `pago_revisar`.",
    registro("pago_revisar", ' AND NOT jsonPayload.motivo="sin_registrar"'), "300s"),
 "pago-sin-registrar": ("Pago por revisar sin nota en Odoo",
    "Un pago no pudo confirmar su pedido, y el sitio no logró anotarlo en Odoo. **Casi siempre ya hay dinero recibido.**\n\n" + datos + "\n\n**Qué hacer**\n\n"
    "Revise primero que Odoo responda. El sitio pudo volver a intentarlo y resolverlo después de este correo: por eso el paso 1 va antes que todo.\n\n"
    "**Si fue con tarjeta, Odoo responde y este correo llega cada día por la misma transacción:** la lista de pagos de Libélula y su consulta de ese cobro pueden contradecirse, y el sitio no sabe cuál vale. "
    "Pregunte a Libélula si el pago es válido y, con la respuesta, siga los pasos de abajo. Si el pago es válido y va a entregar el pedido, confirme el pedido en Odoo. Si no es válido, o no lo va a entregar, anule el pedido y devuelva solo lo que Libélula confirme como recibido y no devuelto. "
    "Al día siguiente el sitio anota ese pago y puede llegar un correo «Pago por revisar» por la misma transacción. Suele ser este mismo pago: antes de descartarlo o de devolver, compruebe en la lista de pagos de Libélula cuántos hay y si ya lo devolvió.\n\n" + pasos +
    "**Puede haber más pagos:** se avisa como máximo una vez cada 90 minutos y el correo muestra uno solo. Pida al equipo técnico la lista completa: "
    "están en el Explorador de registros de Google Cloud, como `pago_revisar` con motivo `sin_registrar`.",
    registro("pago_revisar", ' AND jsonPayload.motivo="sin_registrar"'), "5400s"),
 "prueba-semanal": ("Prueba semanal de las alertas", "Control automático. No requiere ninguna acción.",
    {"displayName": "Prueba semanal", "conditionMatchedLog": {"filter": filtro + '"pago_revisar" AND jsonPayload.motivo="prueba_semanal"'}}, "300s"),
 "cobro-por-verificar": ("Cobro por verificar",
    "El sitio no pudo comprobar si un pedido se pagó. **No prueba que haya dinero.**\n\n" + datos + "\n\n**Qué pasó, según el motivo**\n\n"
    "- `anulacion_sin_comprobar`: la limpieza diaria anuló el pedido por falta de pago, o intentó anularlo, y después no pudo comprobar el pago. También sale si el sitio emitió un QR que no llegó a entregar, porque el pedido cambió en ese momento, y no pudo anularlo: ese QR normalmente no figura en el pedido.\n"
    "- `proveedor_no_configurado`: el cliente pidió otro cobro, pero el anterior es de un proveedor que el sitio ya no usa. El sitio no le deja pagar ese pedido.\n"
    "- `vencido_sin_verificar`: el QR del cliente venció, el banco no respondió al verificarlo y el sitio emitió otro cobro, por QR o con tarjeta. "
    "Si el cliente pagó tarde el primero, puede haber dos pagos del mismo pedido. La transacción de este correo es la anterior.\n\n"
    "**Qué hacer**\n\n"
    "1. Abra el pedido en Odoo. Busque en el proveedor de pago la transacción de este correo y las que el sitio anotó en el pedido («QR emitido» o «Cobro con tarjeta emitido»). "
    "No use las que estén en «Notas del cliente»: las escribe el comprador.\n"
    "2. Compruebe que cada una sea de este pedido y que el monto recibido sea el que se le cobró. Si algo no coincide, no confirme el pedido.\n"
    "3. **Pagada: hay dinero.** Si el pedido no tiene otro pago, confírmelo y anule los cobros que sigan abiertos; si alguno no se puede anular, avise al cliente que no lo pague. Si el pago que ya tiene el pedido es el de esta misma transacción, es uno solo: no devuelva nada por duplicado. Si ya tiene otro pago, o no lo va a entregar, devuelva el que sobra. "
    "Antes de devolver, vea en el pedido si ya se devolvió, y anote la devolución.\n"
    "4. **En revisión: puede haber dinero.** Resuélvala primero en el proveedor de pago; no confirme ni devuelva antes.\n"
    "5. **Vencida o pendiente: todavía no se sabe.** Si es un QR que no se entregó y sigue pendiente, anúlelo en el proveedor de pago. Un pago tardío puede no figurar. Antes de cerrar el caso, búsquelo en el extracto del banco o, si fue con tarjeta, en el panel de la pasarela.\n"
    "6. **Anulada o rechazada, o sin pago tampoco ahí:** no hay dinero que aplicar. Si el cliente aún quiere comprar, no le cobre por otro medio mientras un cobro anterior siga abierto.\n\n"
    "**Puede haber más pedidos:** se avisa como máximo una vez por hora y el correo muestra uno solo. Pida al equipo técnico la lista completa: "
    "están en el Explorador de registros de Google Cloud, como `cobro_por_verificar`.",
    registro("cobro_por_verificar"), "3600s"),
 # Sin `registro`: la señal no lleva pedido, proveedor ni transacción.
 "tope-pedidos": ("El sitio no recibe pedidos nuevos",
    "El sitio dejó de vender por el momento: llegó al máximo de pedidos sin pagar creados en la última hora. **No hay dinero en juego por este aviso.**\n\n"
    "Quien intenta comprar ve un mensaje de que intente más tarde, y no se le cobra. Los pedidos que ya existen se pueden pagar. "
    "**Se libera solo:** el sitio vuelve a vender cuando haya menos pedidos sin pagar creados en los últimos 60 minutos.\n\n"
    "**Qué hacer**\n\n"
    "1. En Odoo, abra las cotizaciones creadas en la última hora cuyo documento de origen es `walisuma.bo`. Vea si son pedidos reales o falsos.\n"
    "2. **Parecen reales** (personas, teléfonos y productos distintos, por ejemplo en una promoción): si no pueden esperar a que se libere solo, pida al equipo técnico que suba el máximo. "
    "Es la variable `MAX_PEDIDOS_PENDIENTES_POR_HORA` del servicio en Cloud Run (40 si nadie la cambió; admite de 1 a 500). "
    "Antes debe revisar los máximos de QR por hora, el del sitio y el de ManejoQRSimple, que son otros límites: si no alcanzan, los pedidos entrarían sin poder cobrarse. Al terminar la promoción, debe volver al valor anterior.\n"
    "3. **Parecen falsos** (datos repetidos o sin sentido, muchos en pocos minutos): **no suba el máximo**, porque entrarían más. "
    "Avise al equipo técnico para que revise que el control anti-bot esté encendido y de dónde vienen.\n"
    "4. **Hay pedidos pagados que siguen como cotización:** no es un problema de ventas. Revise que Odoo y el proveedor de pago respondan, y los correos «Pago por revisar».\n\n"
    "**No anule ni confirme pedidos para liberar el sitio.** Antes de anular uno, compruebe en el proveedor de pago que no tenga un pago. Confirme solo los que tengan el pago comprobado: uno confirmado figura como pagado.\n\n"
    "Mientras el sitio siga rechazando pedidos, este correo se repite como máximo una vez por hora.",
    {"displayName": "Registro tope_pedidos", "conditionMatchedLog": {"filter": filtro + '"tope_pedidos"'}}, "3600s"),
 "aviso-pago-fallido": ("Avisos de pago que fallan",
    "En 30 minutos fallaron 4 o más avisos de pago válidos. Suele ser Odoo o el proveedor caído.\n\n"
    "**Qué hacer:** revise que Odoo responda. El proveedor reintenta; si el corte dura, revise los pagos de ese lapso.",
    {"displayName": "4 o más en 30 minutos", "conditionThreshold": {
        "filter": 'metric.type="logging.googleapis.com/user/%s" AND resource.type="cloud_run_revision" AND resource.labels.service_name="%s"' % (metrica, servicio),
        "comparison": "COMPARISON_GT", "thresholdValue": 3, "duration": "0s", "trigger": {"count": 1},
        "aggregations": [{"alignmentPeriod": "1800s", "perSeriesAligner": "ALIGN_DELTA", "crossSeriesReducer": "REDUCE_SUM"}]}}, None),
}
nombre, texto, condicion, pausa = P[pieza]
# Solo cambia la etiqueta del correo. Valores de la API: CRITICAL, ERROR y WARNING; sin ella dice «No severity».
gravedad = {
    "pago-revisar": "CRITICAL", "pago-sin-registrar": "CRITICAL", "permisos-cambiados": "CRITICAL", "servicio-cambiado": "CRITICAL",
    "cobro-por-verificar": "ERROR", "aviso-pago-fallido": "ERROR", "secretos-cambiados": "ERROR",
    "tope-pedidos": "WARNING", "prueba-semanal": "WARNING",
}[pieza]
estrategia = {"autoClose": "1800s"}
if pausa:
    estrategia["notificationRateLimit"] = {"period": pausa}
print(json.dumps({"displayName": marca + nombre + " — walisuma.bo", "severity": gravedad, "enabled": True, "combiner": "OR", "conditions": [condicion],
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
  local correo nombre p accion=create canales=() sobran=()
  listar channels; listar policies
  if hay_metrica; then accion=update; fi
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
    nombre="$(BUSCADO="${correo,,}" awk 'tolower($2)==ENVIRON["BUSCADO"] {print $1; exit}' "$TMP/actuales")"
    if [[ -z "$nombre" ]]; then
      python3 -I -S -c 'import json,sys; print(json.dumps({"type":"email","displayName":"Alertas walisuma.bo","enabled":True,"labels":{"email_address":sys.stdin.read().strip()},"userLabels":{"origen":"walisuma-alertas","pieza":"correo"}}))' \
        <<<"$correo" >"$TMP/canal.json"
      nombre="$(crear gcloud beta monitoring channels create --channel-content-from-file "$TMP/canal.json" --project "$PROYECTO" --quiet)" \
        || die 3 "No se pudo crear un canal de correo. Repita con el mismo archivo: sin él quedarían menos destinatarios"
    fi
    canales+=("$nombre")
  done <"$TMP/correos"
  while read -r nombre _; do
    [[ " ${canales[*]} " == *" $nombre "* ]] || sobran+=("$nombre")
  done <"$TMP/actuales"
  ok "${#canales[@]} destinatarios"

  info "Métrica de avisos de pago fallidos"
  local descripcion="Avisos de pago con firma válida que terminaron en error. ${MARCA}" filtro="${FILTRO_BASE}\"aviso_pago_fallido\""
  ejecutar gcloud logging metrics "$accion" "$METRICA" --description "$descripcion" --log-filter "$filtro" --project "$PROYECTO" --quiet
  ok "$METRICA"

  info "Políticas"
  guardar_politica pago-revisar "${canales[@]}"
  guardar_politica pago-sin-registrar "${canales[@]}"
  guardar_politica cobro-por-verificar "${canales[@]}"
  guardar_politica aviso-pago-fallido "${canales[@]}"
  guardar_politica tope-pedidos "${canales[@]}"
  # Las de `seguridad` usan los mismos canales: se ponen al día antes de borrar los retirados.
  for p in "${POLITICAS_SEGURIDAD[@]}"; do
    [[ -z "$(nombres policies "$p")" ]] || guardar_politica "$p" "${canales[@]}"
  done
  # Al final: un canal en uso no se puede borrar.
  for nombre in ${sobran[@]+"${sobran[@]}"}; do borrar_canal "$nombre"; done
  [[ ${#sobran[@]} -eq 0 ]] || ok "${#sobran[@]} destinatarios retirados"
}
deshacer_alertas() {
  local p n metrica=0
  listar policies; listar channels
  [[ -z "$(nombres channels vigilante)$(nombres policies prueba-semanal)" ]] || die 2 "Primero deshaga la pieza vigilante"
  for p in "${POLITICAS_SEGURIDAD[@]}"; do
    [[ -z "$(nombres policies "$p")" ]] || die 2 "Primero deshaga la pieza seguridad"
  done
  if hay_metrica; then metrica=1; fi
  info "Retirar políticas, métrica y canales de correo"
  for p in pago-revisar pago-sin-registrar cobro-por-verificar aviso-pago-fallido tope-pedidos; do
    for n in $(nombres policies "$p"); do ejecutar gcloud monitoring policies delete "$n" --project "$PROYECTO" --quiet; done
  done
  if [[ "$metrica" -eq 1 ]]; then
    ejecutar gcloud logging metrics delete "$METRICA" --project "$PROYECTO" --quiet
  fi
  for n in $(nombres channels correo); do borrar_canal "$n"; done
  ok "Alertas retiradas"
}

# ---------------------------------------------------------------- vigilante ---
enlazado() { # De los canales indicados, el que usa la política de la prueba semanal; si ninguno, el primero.
  python3 -I -S - "$TMP/policies.json" "$@" <<'PY'
import json, sys
canales = sys.argv[2:]
usados = {c for p in json.load(open(sys.argv[1])) if p.get("userLabels", {}).get("origen") == "walisuma-alertas"
          and p["userLabels"].get("pieza") == "prueba-semanal" for c in p.get("notificationChannels", [])}
print(next((c for c in canales if c in usados), canales[0] if canales else ""))
PY
}
SA_RUNTIME="walisuma-site-run@${PROYECTO}.iam.gserviceaccount.com"
aplicar_vigilante() {
  local canal n versiones previos=()
  listar channels; listar policies
  [[ -n "$(nombres policies pago-revisar)" ]] || die 2 "Primero aplique la pieza alertas"
  # Una renovación cortada deja más de un canal: se conserva el enlazado y se retiran los demás.
  mapfile -t previos < <(nombres channels vigilante)
  canal="$(enlazado "${previos[@]}")"
  if hay_secreto; then
    versiones="$(gcloud secrets versions list "$SECRETO" --project "$PROYECTO" --filter='state=ENABLED' --format='value(name)' --limit 1 2>/dev/null)" \
      || die 3 "No se pudieron consultar las versiones de $SECRETO. No se modificó"
  else
    versiones="sin_secreto"
  fi
  if [[ -z "$VIGILANTE" && ( -z "$canal" || -z "$versiones" || "$versiones" == sin_secreto ) ]]; then
    die 2 "Faltan las direcciones del vigilante: indique --vigilante-desde"
  fi

  info "Prueba semanal"
  if [[ ${#previos[@]} -gt 1 && "$RENOVAR" -eq 0 ]]; then
    echo "   Aviso: una renovación anterior quedó a medias. Repita con --renovar para cambiar las dos direcciones"
  fi
  if [[ -n "$VIGILANTE" && "$RENOVAR" -eq 0 && -n "$canal" && -n "$versiones" && "$versiones" != sin_secreto ]]; then
    echo "   Ya había direcciones y se conservan. Para cambiarlas use --renovar"
  fi
  if [[ -z "$canal" || "$RENOVAR" -eq 1 ]]; then
    python3 -I -S -c 'import json,sys; print(json.dumps({"type":"webhook_tokenauth","displayName":"Prueba semanal walisuma.bo","enabled":True,"labels":{"url":sys.stdin.read().strip()},"userLabels":{"origen":"walisuma-alertas","pieza":"vigilante"}}))' \
      <"$TMP/semanal" >"$TMP/canal.json"
    canal="$(crear gcloud beta monitoring channels create --channel-content-from-file "$TMP/canal.json" --project "$PROYECTO" --quiet)"
  fi
  guardar_politica prueba-semanal "$canal"

  info "Secreto del vigilante diario"
  if [[ "$versiones" == sin_secreto ]]; then
    ejecutar gcloud secrets create "$SECRETO" --replication-policy automatic --labels origen=walisuma-alertas --project "$PROYECTO" --quiet
  fi
  if [[ -z "$versiones" || "$versiones" == sin_secreto || "$RENOVAR" -eq 1 ]]; then
    tr -d '\n' <"$TMP/diaria" >"$TMP/valor"
    ejecutar gcloud secrets versions add "$SECRETO" --data-file "$TMP/valor" --project "$PROYECTO" --quiet
  fi
  ejecutar gcloud secrets add-iam-policy-binding "$SECRETO" --member "serviceAccount:${SA_RUNTIME}" \
    --role roles/secretmanager.secretAccessor --project "$PROYECTO" --quiet >/dev/null
  ok "$SECRETO, legible solo por la cuenta del sitio"
  if [[ "$RENOVAR" -eq 1 ]]; then
    echo "   Aviso: las instancias activas del sitio siguen con la dirección diaria anterior hasta que se publique otra revisión,"
    echo "   y la versión anterior de $SECRETO sigue legible: después de publicar, deshabilítela en Secret Manager"
  fi
  # Al final: mientras quede más de un canal se sabe que la renovación no terminó.
  for n in "${previos[@]}"; do [[ "$n" == "$canal" ]] || borrar_canal "$n"; done
}
deshacer_vigilante() {
  local n
  if existe gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO"; then die 2 "Primero deshaga la pieza tarea"; fi
  listar channels; listar policies
  info "Retirar la prueba semanal"
  for n in $(nombres policies prueba-semanal); do ejecutar gcloud monitoring policies delete "$n" --project "$PROYECTO" --quiet; done
  for n in $(nombres channels vigilante); do borrar_canal "$n"; done
  ok "Prueba semanal retirada. El secreto $SECRETO se conserva; los controles se pausan en Healthchecks.io"
}

# -------------------------------------------------------------------- tarea ---
CUENTA_TAREA="${SA_TAREA}@${PROYECTO}.iam.gserviceaccount.com"
# Google solo admite pausar una tarea ENABLED y reanudar una PAUSED.
estado_tarea() {
  gcloud scheduler jobs describe "$TAREA" --location "$REGION" --project "$PROYECTO" --format='value(state)' 2>/dev/null \
    || die 3 "No se pudo leer el estado de la tarea. Se detuvo aquí; repita el script"
}
aplicar_tarea() {
  local codigo="" estado="" cuenta=0 intento accion=create
  hay_secreto || die 2 "Primero aplique la pieza vigilante"
  # Se comprueba todo antes de escribir.
  if hay_cuenta; then cuenta=1; fi
  if hay_tarea; then accion=update; estado="$(estado_tarea)"; fi
  info "Cuenta de servicio de la tarea (sin roles)"
  ejecutar gcloud services enable cloudscheduler.googleapis.com --project "$PROYECTO" --quiet
  if [[ "$cuenta" -eq 0 ]]; then
    ejecutar gcloud iam service-accounts create "$SA_TAREA" --display-name "Tarea diaria de walisuma.bo" --description "$MARCA" --project "$PROYECTO" --quiet
  fi
  ok "$CUENTA_TAREA"

  info "Variables del servicio (crea una revisión nueva)"
  ejecutar gcloud run services update "$SERVICIO" --region "$REGION" --project "$PROYECTO" --quiet \
    --update-env-vars "TAREAS_AUDIENCIA=${URL},TAREAS_CUENTA=${CUENTA_TAREA}" --update-secrets "VIGILANTE_URL=${SECRETO}:latest"
  # Sin token la ruta debe rechazar con 401. Un 403 no sirve: Cloud Run lo da antes de llegar a ella.
  if [[ "$SIMULAR" -eq 0 ]]; then
    for intento in 1 2 3; do
      codigo="$(curl -s -o /dev/null -m 30 -w '%{http_code}' -X POST -d '' "${URL}${RUTA}" || true)"
      [[ "$codigo" != 401 ]] || break
      [[ "$intento" -eq 3 ]] || sleep "${ESPERA_REINTENTO:-10}"
    done
    if [[ "$codigo" != 401 ]]; then
      # Sin respuesta (000) o con un fallo del servidor (5xx) no se sabe si la ruta está protegida: no se pausa.
      if [[ "$estado" == ENABLED && ! "$codigo" =~ ^(000|5..)?$ ]]; then
        ejecutar gcloud scheduler jobs pause "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet
        estado="PAUSED"
      fi
      die 3 "La ruta ${RUTA} respondió ${codigo:-nada} sin token, y debía rechazar con 401. No se programó la tarea${estado:+; la que ya existía queda en estado ${estado}}. Para quitar lo ya hecho use --deshacer"
    fi
    ok "La ruta rechaza llamadas sin token"
  else
    echo "   · Que la ruta rechace llamadas sin token se comprobará al aplicar"
  fi

  info "Cloud Scheduler"
  ejecutar gcloud scheduler jobs "$accion" http "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet \
    --description "$MARCA" --schedule "30 6 * * *" --time-zone "America/La_Paz" --uri "${URL}${RUTA}" --http-method POST \
    --oidc-service-account-email "$CUENTA_TAREA" --oidc-token-audience "$URL" \
    --attempt-deadline 300s --max-retry-attempts 2 --min-backoff 60s
  # `update` no reanuda una tarea en pausa.
  [[ "$estado" != PAUSED ]] || ejecutar gcloud scheduler jobs resume "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet
  ok "$TAREA: todos los días a las 06:30 de La Paz"
}
deshacer_tarea() {
  local tarea=0 cuenta=0
  # Primero se comprueba que las dos sean propias: si una es ajena, no se retira nada.
  if hay_tarea; then tarea=1; fi
  if hay_cuenta; then cuenta=1; fi
  info "Retirar la tarea diaria"
  [[ "$tarea" -eq 0 ]] || ejecutar gcloud scheduler jobs delete "$TAREA" --location "$REGION" --project "$PROYECTO" --quiet
  ejecutar gcloud run services update "$SERVICIO" --region "$REGION" --project "$PROYECTO" --quiet \
    --remove-env-vars TAREAS_AUDIENCIA,TAREAS_CUENTA --remove-secrets VIGILANTE_URL
  [[ "$cuenta" -eq 0 ]] || ejecutar gcloud iam service-accounts delete "$CUENTA_TAREA" --project "$PROYECTO" --quiet
  ok "Tarea, variables y cuenta retiradas"
}

# ---------------------------------------------------------------- seguridad ---
aplicar_seguridad() {
  local p canales=()
  listar channels; listar policies
  mapfile -t canales < <(nombres channels correo)
  [[ -n "$(nombres policies pago-revisar)" && ${#canales[@]} -gt 0 ]] || die 2 "Primero aplique la pieza alertas"
  info "Políticas sobre los registros de auditoría"
  for p in "${POLITICAS_SEGURIDAD[@]}"; do guardar_politica "$p" "${canales[@]}"; done
}
deshacer_seguridad() {
  local p n
  listar policies
  info "Retirar las políticas de seguridad"
  for p in "${POLITICAS_SEGURIDAD[@]}"; do
    for n in $(nombres policies "$p"); do ejecutar gcloud monitoring policies delete "$n" --project "$PROYECTO" --quiet; done
  done
  ok "Alertas de seguridad retiradas. Los canales de correo siguen: son de la pieza alertas"
}

if [[ "$DESHACER" -eq 1 ]]; then "deshacer_${PIEZA}"; else "aplicar_${PIEZA}"; fi
[[ "$SIMULAR" -eq 0 ]] || printf '\nSimulación: no se escribió nada. Para aplicar, agregue --aplicar.\n'
