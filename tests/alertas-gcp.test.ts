import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Cada corrida del script lanza decenas de procesos: en un CI cargado supera los 5 s por omisión.
vi.setConfig({ testTimeout: 30_000 });

/**
 * Ejecuta infra/gcp/alertas-gcp.sh con `gcloud` y `curl` falsos: ninguna prueba sale a la red.
 * El falso guarda el estado como archivos, para comprobar que repetir el script no duplica nada.
 */
const RAIZ = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(RAIZ, "infra/gcp/alertas-gcp.sh");

const GCLOUD_FALSO = `#!/usr/bin/env -S python3 -I -S
import json, os, sys, time
a = sys.argv[1:]; E = os.environ["ESTADO"]; linea = " ".join(a)
open(os.path.join(E, "registro"), "a").write(linea + "\\n")
def salir(m): sys.stderr.write("ERROR: (gcloud) " + m + "\\n"); sys.exit(1)
def op(n): return a[a.index(n) + 1] if n in a else None
def ruta(t, n): return os.path.join(E, t + "__" + n.replace("/", "_"))
def todos(t): return [json.load(open(os.path.join(E, f))) for f in sorted(os.listdir(E)) if f.startswith(t + "__")]
if os.environ.get("CLOUDSDK_CORE_DISABLE_FILE_LOGGING") != "1": salir("guardaría datos en sus registros locales")
if os.environ.get("FALLO") and os.environ["FALLO"] in linea: salir("PERMISSION_DENIED: denied uno@example.com https://hc-ping.com/11111111-1111-4111-8111-111111111111")
APAGADA = os.path.join(E, "scheduler-apagado")
if a[:2] == ["scheduler", "jobs"] and os.path.exists(APAGADA): salir("SERVICE_DISABLED: Cloud Scheduler API has not been used in project")
if a[:3] == ["services", "enable", "cloudscheduler.googleapis.com"] and os.path.exists(APAGADA): os.remove(APAGADA)
def recurso(t, accion, nombre, datos=None):
    r = ruta(t, nombre)
    if accion == "create":
        if os.path.exists(r): salir("ALREADY_EXISTS")
        json.dump(datos or {}, open(r, "w"))
    elif not os.path.exists(r): salir("NOT_FOUND: no existe")
    elif accion == "update" and datos is not None: json.dump(datos, open(r, "w"))
    elif accion == "delete": os.remove(r)
    elif accion in ("pause", "resume"):
        d = json.load(open(r))
        if d["state"] != ("ENABLED" if accion == "pause" else "PAUSED"): salir("FAILED_PRECONDITION: estado " + d["state"])
        json.dump({**d, "state": "PAUSED" if accion == "pause" else "ENABLED"}, open(r, "w"))
if a[:2] == ["auth", "list"]: print("prueba@example.com")
elif a[:3] == ["run", "services", "describe"]: print("https://sitio.example.com")
elif a[:3] == ["beta", "monitoring", "channels"]:
    if a[3] == "list": print(json.dumps(todos("canal")))
    elif a[3] == "create":
        d = json.load(open(op("--channel-content-from-file")))
        d["name"] = "projects/p/notificationChannels/%d" % time.time_ns()
        recurso("canal", "create", d["name"], d); print(d["name"])
    else:
        if any(a[4] in p["notificationChannels"] for p in todos("politica")): salir("FAILED_PRECONDITION: canal en uso")
        recurso("canal", "delete", a[4])
elif a[:2] == ["monitoring", "policies"]:
    if a[2] == "list": print(json.dumps(todos("politica")))
    elif a[2] == "delete": recurso("politica", "delete", a[3])
    elif op("--policy-from-file"):
        d = json.load(open(op("--policy-from-file")))
        if a[2] == "create":
            f = os.path.join(E, "metrica-lenta")
            if "conditionThreshold" in d["conditions"][0] and os.path.exists(f): os.remove(f); salir("NOT_FOUND: Cannot find metric")
            d["name"] = "projects/p/alertPolicies/" + d["userLabels"]["pieza"]
        else: d["name"] = a[3]
        recurso("politica", a[2], d["name"], d)
    else:
        d = json.load(open(ruta("politica", a[3])))
        mas, menos = op("--add-notification-channels"), op("--remove-notification-channels")
        c = [x for x in d["notificationChannels"] if x != menos]
        if mas and mas not in c: c.append(mas)
        d["notificationChannels"] = c; recurso("politica", "update", a[3], d)
elif a[:2] == ["logging", "metrics"]: 
    recurso("metrica", a[2], a[3], {"filtro": op("--log-filter"), "descripcion": op("--description")})
    if a[2] == "describe": print(json.load(open(ruta("metrica", a[3])))["descripcion"])
elif a[:3] == ["secrets", "versions", "list"]:
    if os.path.exists(ruta("version", a[3])): print("1")
elif a[:3] == ["secrets", "versions", "add"]: json.dump(open(op("--data-file")).read(), open(ruta("version", a[3]), "w"))
elif a[:2] == ["secrets", "add-iam-policy-binding"]: pass
elif a[0] == "secrets":
    recurso("secreto", a[1], a[2], {"etiquetas": op("--labels")})
    if a[1] == "describe": print((json.load(open(ruta("secreto", a[2]))).get("etiquetas") or "").replace("origen=", ""))
elif a[:2] == ["iam", "service-accounts"]:
    c = a[3].split("@")[0]; recurso("cuenta", a[2], c, {"descripcion": op("--description")})
    if a[2] == "describe": print(json.load(open(ruta("cuenta", c)))["descripcion"])
elif a[:2] == ["scheduler", "jobs"]:
    n = a[4] if a[3] == "http" else a[3]; f = ruta("tarea", n)
    previo = json.load(open(f)) if os.path.exists(f) else {"state": "ENABLED"}
    recurso("tarea", a[2], n, {"linea": linea, "state": previo["state"], "descripcion": op("--description")})
    if a[2] == "describe": print(previo["descripcion" if "description" in linea else "state"])
`;

/** Anota sus argumentos, que cualquier usuario del equipo puede ver, y llama al verdadero. */
const espia = (orden: string) => `#!/usr/bin/env bash
echo "${orden} $*" >> "$ESTADO/registro"
exec /usr/bin/${orden} "$@"
`;

const CURL_FALSO = `#!/usr/bin/env bash
echo "curl $*" >> "$ESTADO/registro"
printf '%s' "$CODIGO_RUTA"
`;

const SEMANAL = "https://hc-ping.com/11111111-1111-4111-8111-111111111111";
const DIARIA = "https://hc-ping.com/22222222-2222-4222-8222-222222222222";
const OTRA = "https://hc-ping.com/33333333-3333-4333-8333-333333333333";
const ESCRITURA = /\b(create|update|delete|add|enable|add-iam-policy-binding)\b/;

interface Canal { name: string; type: string; labels: Record<string, string>; userLabels: Record<string, string> }
interface Politica {
  name: string;
  displayName: string;
  severity: string;
  documentation: { content: string };
  notificationChannels: string[];
  alertStrategy: { notificationRateLimit?: { period: string } };
  conditions: {
    conditionMatchedLog?: { filter: string; labelExtractors: Record<string, string> };
    conditionThreshold?: { filter: string; thresholdValue: number; aggregations: { alignmentPeriod: string }[] };
  }[];
}

let dir: string;
let estado: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "alertas-"));
  estado = path.join(dir, "estado");
  mkdirSync(estado);
  for (const [n, c] of [["gcloud", GCLOUD_FALSO], ["curl", CURL_FALSO], ["awk", espia("awk")]] as const) {
    writeFileSync(path.join(dir, n), c);
    chmodSync(path.join(dir, n), 0o755);
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function archivo(nombre: string, texto: string) {
  const f = path.join(dir, nombre);
  writeFileSync(f, texto);
  return f;
}

function correr(pieza: string, extra: string[] = [], { aplicar = true, proyecto = "walisuma-site-staging", ambiente = "staging", fallo = "", codigo = "401" } = {}) {
  const registro = path.join(estado, "registro");
  rmSync(registro, { force: true });
  const r = spawnSync(
    "bash",
    [SCRIPT, "--project", proyecto, "--ambiente", ambiente, "--pieza", pieza, ...(aplicar ? ["--aplicar", "--si"] : []), ...extra],
    {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ESTADO: estado, ESPERA_REINTENTO: "0", FALLO: fallo, CODIGO_RUTA: codigo },
    },
  );
  const llamadas = existsSync(registro) ? readFileSync(registro, "utf8").trim().split("\n") : [];
  return { ...r, llamadas, escrituras: llamadas.filter((l) => ESCRITURA.test(l)) };
}

function guardados<T>(tipo: string): T[] {
  return readdirSync(estado)
    .filter((f) => f.startsWith(`${tipo}__`))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(estado, f), "utf8")) as T);
}
const politica = (pieza: string) => guardados<Politica>("politica").find((p) => p.name.endsWith(`/${pieza}`))!;
const correos = () => guardados<Canal>("canal").filter((c) => c.type === "email").map((c) => c.labels.email_address).sort();

const alertas = (lista = "uno@example.com\ndos@example.com\n") => correr("alertas", ["--correos-desde", archivo("correos", lista)]);
const vigilante = () => archivo("vigilante", `semanal=${SEMANAL}\ndiaria=${DIARIA}\n`);

function bien(r: ReturnType<typeof correr>) {
  expect(r.status, r.stderr).toBe(0);
  return r;
}

describe("alertas-gcp.sh: alertas", () => {
  it("por omisión solo simula: muestra el plan, no escribe y no revela los correos", () => {
    const r = bien(correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], { aplicar: false }));
    expect(r.escrituras).toEqual([]);
    expect(r.stdout).toContain("SIMULACIÓN");
    expect(r.stdout.match(/\[simulación\] gcloud monitoring policies create/g)).toHaveLength(5);
    expect(r.stdout + r.stderr).not.toContain("uno@example.com");
  });

  it.each([["walisuma-site", "staging"], ["walisuma-site-staging", "production"], ["otro-proyecto", "staging"]])(
    "rechaza %s como %s: el par debe ser el de .devsecops.yml",
    (proyecto, ambiente) => {
      const r = correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], { proyecto, ambiente });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(".devsecops.yml");
      expect(r.llamadas).toEqual([]);
    },
  );

  it("acepta el proyecto de producción con su ambiente, sin marca en el asunto", () => {
    bien(correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], { proyecto: "walisuma-site", ambiente: "production" }));
    expect(politica("pago-revisar").displayName).not.toContain("[");
  });

  it("no cambia ni borra una métrica con el mismo nombre que no creó", () => {
    writeFileSync(path.join(estado, "metrica__walisuma_aviso_pago_fallido"), JSON.stringify({ filtro: "ajeno", descripcion: "otro uso" }));
    for (const r of [alertas(), correr("alertas", ["--deshacer"])]) {
      expect(r.status).toBe(2);
      expect(r.escrituras).toEqual([]);
    }
  });

  it("crea una política por señal, con los nombres del código y sin correos en la línea de comandos", () => {
    const r = bien(alertas());
    const filtros = ["pago-revisar", "cobro-por-verificar"].map((p) => politica(p).conditions[0].conditionMatchedLog!);
    expect(filtros[0].filter).toBe(
      'resource.type="cloud_run_revision" AND resource.labels.service_name="walisuma-site" AND severity=ERROR AND jsonPayload.alerta="pago_revisar" AND NOT jsonPayload.motivo="sin_registrar"',
    );
    expect(filtros[1].filter).toContain('jsonPayload.alerta="cobro_por_verificar"');
    expect(Object.keys(filtros[0].labelExtractors).sort()).toEqual(["motivo", "proveedor", "ref", "tx"]);
    expect(politica("cobro-por-verificar").alertStrategy.notificationRateLimit?.period).toBe("3600s");
    expect(politica("pago-revisar").displayName).toMatch(/^\[STAGING\]/);
    expect(guardados<{ filtro: string }>("metrica")[0].filtro).toContain('jsonPayload.alerta="aviso_pago_fallido"');
    for (const p of guardados<Politica>("politica")) expect(p.notificationChannels).toHaveLength(2);
    expect(r.llamadas.join("\n") + r.stdout + r.stderr).not.toMatch(/(uno|dos)@example\.com/);
  });

  it("el motivo que se repite en cada consulta va aparte, para no agotar los avisos de un pago real", () => {
    bien(alertas());
    const p = politica("pago-sin-registrar");
    expect(p.conditions[0].conditionMatchedLog!.filter).toMatch(/alerta="pago_revisar" AND jsonPayload\.motivo="sin_registrar"$/);
    expect(p.alertStrategy.notificationRateLimit?.period).toBe("5400s");
  });

  it("avisa con 4 fallos en 30 minutos, no con 3", () => {
    bien(alertas());
    const c = politica("aviso-pago-fallido").conditions[0].conditionThreshold!;
    expect(c.thresholdValue).toBe(3);
    expect(c.aggregations[0].alignmentPeriod).toBe("1800s");
    expect(c.filter).toContain("logging.googleapis.com/user/walisuma_aviso_pago_fallido");
  });

  it("repetirlo no duplica nada, y sin archivo conserva los destinatarios", () => {
    bien(alertas());
    const antes = readdirSync(estado).filter((f) => f !== "registro").sort();
    bien(alertas());
    bien(correr("alertas"));
    expect(readdirSync(estado).filter((f) => f !== "registro").sort()).toEqual(antes);
    expect(correos()).toEqual(["dos@example.com", "uno@example.com"]);
  });

  it("el correo de cobro por verificar explica cada motivo que emite el sitio, y que no prueba que haya dinero", () => {
    bien(alertas());
    const texto = politica("cobro-por-verificar").documentation.content;
    const tipo = /cobro_por_verificar: ((?:"\w+"(?: \| )?)+);/.exec(readFileSync(path.join(RAIZ, "lib/alertas.ts"), "utf8"))![1];
    const motivos = [...tipo.matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const explicados = [...texto.matchAll(/^- `(\w+)`:/gm)].map((m) => m[1]);
    expect(motivos).toContain("proveedor_no_configurado");
    expect(explicados.sort()).toEqual(motivos.sort());
    expect(texto).toContain("No prueba que haya dinero");
    expect(texto).toMatch(/`anulacion_sin_comprobar`.*emitió un QR que no llegó a entregar/);
    // Dos solicitudes pueden compartir el QR: el pago «duplicado» sería el único.
    expect(texto).toMatch(/es el de esta misma transacción, es uno solo: no devuelva nada por duplicado/);
    // Un pago tardío figura «en revisión», o sigue «vencido» si el banco no respondió: no se cierra el caso.
    expect(texto).toMatch(/En revisión: puede haber dinero.*no confirme ni devuelva antes/);
    expect(texto).toMatch(/Vencida o pendiente: todavía no se sabe.*extracto del banco/);
    // Las notas del cliente son texto libre: podría escribir ahí una transacción de otro pedido.
    expect(texto).toMatch(/No use las que estén en «Notas del cliente»/);
  });

  it("el correo de pago por revisar explica cada motivo, y dice que puede haber más pagos y dónde verlos", () => {
    bien(alertas());
    const texto = politica("pago-revisar").documentation.content;
    const leer = (archivo: string, tipo: RegExp) => [...tipo.exec(readFileSync(path.join(RAIZ, archivo), "utf8"))![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const motivos = [...leer("lib/commerce/types.ts", /type MotivoRevision = (.+);/), ...leer("lib/alertas.ts", /pago_revisar: MotivoRevision \| (.+);/)];
    const explicados = [...texto.matchAll(/^- `(\w+)`:/gm)].map((m) => m[1]);
    expect(motivos).toContain("monto_distinto");
    expect(motivos).toContain("orden_inexistente");
    // `sin_registrar` tiene su propio correo.
    expect(explicados.sort()).toEqual(motivos.filter((m) => m !== "sin_registrar").sort());
    // Un pago sin pedido no deja nota en Odoo: si llega un solo correo por varios, los demás solo están en el registro.
    expect(texto).toMatch(/`orden_inexistente`.*único rastro/);
    expect(texto).toMatch(/Puede haber más pagos:.*Explorador de registros de Google Cloud, como `pago_revisar`/);
    // Cada pago de una transacción lleva su nota: ya no se suman.
    expect(texto).toMatch(/`monto_distinto`.*más de un pago.*cada pago lleva su propia nota con su monto/);
    expect(texto).not.toContain("sumados");
    // Los plazos del correo son los de la conciliación.
    expect(texto).toMatch(/`orden_inexistente`.*los tres primeros días y después cada martes, hasta 30 días/);
    const conciliacion = readFileSync(path.join(RAIZ, "lib/tareas/conciliacion.ts"), "utf8");
    expect(conciliacion).toContain("VENTANA_MS = 30 * DIA_MS");
    expect(conciliacion).toContain("RECIENTE_MS = 3 * DIA_MS");
    expect(readFileSync(path.join(RAIZ, "lib/tareas/diaria.ts"), "utf8")).toContain('p.reciente || dia === "Tue"');
  });

  it("el correo del tope de pedidos dice que el sitio no vende, que no hay dinero en juego y cuándo no subir el máximo", () => {
    bien(alertas());
    const p = politica("tope-pedidos");
    const texto = p.documentation.content;
    const leer = (archivo: string) => readFileSync(path.join(RAIZ, archivo), "utf8");
    expect(leer("lib/alertas.ts")).toMatch(/^ {2}tope_pedidos: "/m);
    expect(p.conditions[0].conditionMatchedLog).toEqual({
      filter: 'resource.type="cloud_run_revision" AND resource.labels.service_name="walisuma-site" AND severity=ERROR AND jsonPayload.alerta="tope_pedidos"',
    });
    expect(p.alertStrategy.notificationRateLimit?.period).toBe("3600s");
    expect(texto).toContain("dejó de vender por el momento");
    expect(texto).toContain("No hay dinero en juego");
    expect(texto).toContain("Se libera solo");
    expect(texto).toMatch(/Parecen falsos.*no suba el máximo/);
    expect(texto).toMatch(/No anule ni confirme pedidos para liberar el sitio\.\*\* Antes de anular uno, compruebe en el proveedor de pago que no tenga un pago\. Confirme solo los que tengan el pago comprobado/);
    // El nombre, el valor y los límites que indica el correo son los del código.
    const [, min, max, omision] = /MAX_PEDIDOS_PENDIENTES_POR_HORA: z\.coerce\.number\(\)\.int\(\)\.min\((\d+)\)\.max\((\d+)\)\.default\((\d+)\)/.exec(leer("lib/config.ts"))!;
    expect(texto).toContain(`\`MAX_PEDIDOS_PENDIENTES_POR_HORA\` del servicio en Cloud Run (${omision} si nadie la cambió; admite de ${min} a ${max})`);
  });

  it("el correo de un pago sin nota explica qué hacer si Libélula se contradice", () => {
    bien(alertas());
    const texto = politica("pago-sin-registrar").documentation.content;
    expect(texto).toMatch(/la lista de pagos de Libélula y su consulta de ese cobro pueden contradecirse.*Pregunte a Libélula si el pago es válido/);
    expect(texto).toMatch(/Si no es válido, o no lo va a entregar, anule el pedido y devuelva solo lo que Libélula confirme como recibido y no devuelto/);
    // Una transacción puede tener dos pagos: el correo siguiente no siempre es el mismo.
    expect(texto).toMatch(/Suele ser este mismo pago: antes de descartarlo o de devolver, compruebe.*cuántos hay/);
  });

  it.each(["pago-revisar", "pago-sin-registrar"])("el correo de %s no lleva a devolver ni a confirmar de más", (pieza) => {
    bien(alertas());
    const texto = politica(pieza).documentation.content;
    expect(texto).toMatch(/En revisión: puede haber dinero.*no confirme ni devuelva antes/);
    expect(texto).toMatch(/Pendiente, vencida, anulada, rechazada o no aparece: todavía no se sabe\.\*\* No cierre el caso ni cobre de nuevo.*extracto del banco.*Si al día siguiente tampoco figura ahí/);
    // «No tiene otro pago» no se comprueba solo en Odoo: puede faltar el aviso de un segundo cobro.
    expect(texto).toMatch(/las que el sitio anotó en el pedido \(«QR emitido» o «Cobro con tarjeta emitido»\)/);
    expect(texto).toMatch(/Anule los cobros que sigan abiertos.*avise al cliente que no lo pague/);
    // La conciliación agrupa los pagos de una misma deuda de tarjeta y avisa una sola transacción.
    expect(texto).toMatch(/cuántos pagos tiene.*una misma transacción puede tener dos/);
    // Si Odoo confirmó el pedido pero se cortó la respuesta, el pago que falta anotar es el mismo.
    expect(texto).toMatch(/Hay un solo pago, por el monto cobrado y sin devolver, y va a entregar el pedido:\*\* no devuelva nada/);
    expect(texto).toMatch(/Hay más de un pago y va a entregar el pedido:\*\* conserve uno.*devuelva solo lo que sobra.*dos ingresos de dinero.*siga el paso 8/);
    expect(texto).toMatch(/No va a entregar el pedido:\*\* \*\*anule primero el pedido en Odoo.*después devuelva todo lo recibido, aunque sea un solo pago/);
    expect(texto).toMatch(/Ningún pago es por el monto cobrado:\*\* no confirme ni entregue/);
    expect(texto).toMatch(/Sin pedido:\*\*.*No devuelva nada sin comprobar antes/);
    expect(texto).toMatch(/Antes de cualquier devolución,\*\* compruebe que no se haya hecho ya.*cuenta de origen/);
    expect(texto).toMatch(/No use lo que digan la dirección, la ciudad ni las «Notas del cliente»/);
    expect(texto).toContain("Puede haber más pagos");
  });

  it("actualiza el texto de una política que ya existe, sin crear otra ni cambiar sus destinatarios", () => {
    bien(alertas());
    const nueva = politica("cobro-por-verificar");
    const vieja = { ...nueva, documentation: { content: "texto de la versión 1.0" } };
    const enDisco = path.join(estado, `politica__${nueva.name.replaceAll("/", "_")}`);
    writeFileSync(enDisco, JSON.stringify(vieja));

    const simulada = bien(correr("alertas", [], { aplicar: false }));
    expect(simulada.escrituras).toEqual([]);
    expect(simulada.stdout).toContain(`[simulación] gcloud monitoring policies update ${nueva.name} `);
    expect(simulada.stdout).not.toContain("policies create");
    expect(politica("cobro-por-verificar")).toEqual(vieja);

    const real = bien(correr("alertas"));
    expect(real.llamadas.filter((l) => l.includes("policies create"))).toEqual([]);
    expect(guardados("politica")).toHaveLength(5);
    expect(politica("cobro-por-verificar")).toEqual(nueva);
  });

  it("con otra lista, agrega y retira destinatarios hasta que coincida", () => {
    bien(alertas());
    bien(alertas("UNO@example.com\ntres@example.com\n"));
    expect(correos()).toEqual(["tres@example.com", "uno@example.com"]);
    const vivos = guardados<Canal>("canal").map((c) => c.name).sort();
    expect([...politica("pago-revisar").notificationChannels].sort()).toEqual(vivos);
  });

  it("con dos políticas iguales no adivina cuál es la buena", () => {
    bien(alertas());
    writeFileSync(path.join(estado, "politica__copia"), JSON.stringify({ ...politica("pago-revisar"), name: "projects/p/alertPolicies/copia" }));
    const r = correr("alertas");
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("Hay más de un recurso");
  });

  it("espera a que la métrica nueva esté disponible", () => {
    writeFileSync(path.join(estado, "metrica-lenta"), "");
    bien(alertas());
    expect(politica("aviso-pago-fallido")).toBeDefined();
  });

  it("no toca recursos ajenos y al deshacer retira solo los propios", () => {
    const canal = { type: "email", labels: { email_address: "ajeno@example.com" } };
    const ajenos = [
      { name: "projects/p/notificationChannels/8", ...canal },
      { name: "projects/p/notificationChannels/9", ...canal, userLabels: { origen: "otro", pieza: "correo" } },
    ];
    ajenos.forEach((c, i) => writeFileSync(path.join(estado, `canal__ajeno${i}`), JSON.stringify(c)));
    bien(alertas());
    bien(correr("alertas", ["--deshacer"]));
    expect(guardados<Canal>("canal")).toEqual(ajenos);
    expect(guardados("politica")).toHaveLength(0);
    expect(guardados("metrica")).toHaveLength(0);
    bien(correr("alertas", ["--deshacer"]));
  });

  it("deshacer en simulación no borra", () => {
    bien(alertas());
    const r = bien(correr("alertas", ["--deshacer"], { aplicar: false }));
    expect(r.escrituras).toEqual([]);
    expect(guardados("politica")).toHaveLength(5);
  });

  it("aunque Google repita un correo en el error, no se muestra", () => {
    const r = correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], { fallo: "channels create" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("PERMISSION_DENIED");
    expect(r.stdout + r.stderr).not.toMatch(/uno@example|hc-ping/);
  });

  it.each(["channels list", "policies list", "metrics describe"])("si no puede consultar (%s), se detiene sin crear políticas", (fallo) => {
    const r = correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], { fallo });
    expect(r.status).toBe(3);
    expect(guardados("politica")).toHaveLength(0);
  });

  it("rechaza listas vacías o inválidas y archivos dentro del repositorio", () => {
    expect(correr("alertas").status).toBe(2);
    expect(alertas("\n").status).toBe(2);
    expect(alertas("uno@example.com\nno es un correo\n").status).toBe(2);
    const r = correr("alertas", ["--correos-desde", path.join(RAIZ, "package.json")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("dentro de un repositorio");
    expect(guardados("canal")).toHaveLength(0);
  });
});

describe("alertas-gcp.sh: vigilante", () => {
  it("exige las alertas y dos direcciones válidas y distintas", () => {
    expect(correr("vigilante", ["--vigilante-desde", vigilante()]).status).toBe(2);
    bien(alertas());
    expect(correr("vigilante").status).toBe(2);
    for (const malo of [`semanal=${SEMANAL}\n`, `semanal=${SEMANAL}\ndiaria=${SEMANAL}\n`, `semanal=${SEMANAL}\ndiaria=https://otro.example/x\n`]) {
      expect(correr("vigilante", ["--vigilante-desde", archivo("v", malo)]).status, malo).toBe(2);
    }
  });

  it("solo la prueba semanal sale al vigilante, sin datos de pagos y sin mostrar las direcciones", () => {
    bien(alertas());
    const r = bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const canal = guardados<Canal>("canal").find((c) => c.type === "webhook_tokenauth")!;
    expect(canal.labels.url).toBe(SEMANAL);
    const p = politica("prueba-semanal");
    expect(p.notificationChannels).toEqual([canal.name]);
    expect(p.conditions[0].conditionMatchedLog!.filter).toMatch(/motivo="prueba_semanal"$/);
    expect(JSON.stringify(p)).not.toContain("extracted_label");
    expect(p.conditions[0].conditionMatchedLog!.labelExtractors).toBeUndefined();
    const demas = guardados<Politica>("politica").filter((x) => x.name !== p.name);
    expect(demas).toHaveLength(5);
    for (const x of demas) expect(x.notificationChannels, x.name).not.toContain(canal.name);
    expect(guardados<string>("version")).toEqual([DIARIA]);
    expect(r.llamadas.join("\n") + r.stdout + r.stderr).not.toContain("hc-ping.com");
  });

  it("repetirlo no rota el secreto ni duplica el canal; volver a aplicar alertas conserva el enlace", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const r = bien(correr("vigilante"));
    expect(r.llamadas.filter((l) => /versions add|channels create/.test(l))).toEqual([]);
    bien(correr("alertas"));
    expect(politica("prueba-semanal").notificationChannels).toHaveLength(1);
  });

  it("--renovar reemplaza las dos direcciones", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const r = bien(correr("vigilante", ["--renovar", "--vigilante-desde", archivo("v2", `semanal=${OTRA}\ndiaria=${SEMANAL}\n`)]));
    const canales = guardados<Canal>("canal").filter((c) => c.type === "webhook_tokenauth");
    expect(canales.map((c) => c.labels.url)).toEqual([OTRA]);
    expect(guardados<string>("version")).toEqual([SEMANAL]);
    expect(r.stdout).toContain("siguen con la dirección diaria anterior");
    expect(r.stdout).toContain("sigue legible");
  });

  it("no usa un secreto con el mismo nombre que no creó", () => {
    bien(alertas());
    writeFileSync(path.join(estado, "secreto__walisuma-vigilante-url"), "{}");
    const r = correr("vigilante", ["--vigilante-desde", vigilante()]);
    expect(r.status).toBe(2);
    expect(r.escrituras).toEqual([]);
  });

  describe("si --renovar se corta", () => {
    const webhooks = () => guardados<Canal>("canal").filter((c) => c.type === "webhook_tokenauth");
    const nuevo = () => archivo("v2", `semanal=${OTRA}\ndiaria=${SEMANAL}\n`);
    // Antes de enlazar el canal nuevo, y antes de borrar el anterior.
    describe.each(["policies update", "channels delete"])("en «%s»", (fallo) => {
      beforeEach(() => {
        bien(alertas());
        bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
        expect(correr("vigilante", ["--renovar", "--vigilante-desde", nuevo()], { fallo }).status).not.toBe(0);
        expect(webhooks()).toHaveLength(2);
      });

      it("repetirlo termina la renovación", () => {
        bien(correr("vigilante", ["--renovar", "--vigilante-desde", nuevo()]));
        expect(webhooks().map((c) => c.labels.url)).toEqual([OTRA]);
        expect(guardados<string>("version")).toEqual([SEMANAL]);
      });

      it("sin --renovar conserva el canal enlazado, y alertas sigue funcionando", () => {
        const [enlazado] = politica("prueba-semanal").notificationChannels;
        bien(correr("alertas"));
        expect(bien(correr("vigilante")).stdout).toContain("quedó a medias");
        expect(webhooks().map((c) => c.name)).toEqual([enlazado]);
      });

      it("deshacer exige el orden y después retira los dos canales", () => {
        expect(correr("alertas", ["--deshacer"]).status).toBe(2);
        expect(guardados("politica")).toHaveLength(6);
        bien(correr("vigilante", ["--deshacer"]));
        expect(webhooks()).toHaveLength(0);
      });
    });
  });

  it("se puede deshacer aunque Cloud Scheduler nunca se haya habilitado", () => {
    writeFileSync(path.join(estado, "scheduler-apagado"), "");
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    bien(correr("vigilante", ["--deshacer"]));
    expect(guardados("politica")).toHaveLength(5);
  });

  it.each(["versions list", "secrets describe"])("si no puede consultar (%s), se detiene sin escribir", (fallo) => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const r = correr("vigilante", ["--vigilante-desde", vigilante()], { fallo });
    expect(r.status).toBe(3);
    expect(r.escrituras).toEqual([]);
  });

  it("avisa si recibe direcciones nuevas sin --renovar", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    expect(bien(correr("vigilante", ["--vigilante-desde", vigilante()])).stdout).toContain("use --renovar");
  });
});

describe("alertas-gcp.sh: tarea", () => {
  /** Estado que dejan las dos piezas anteriores, escrito a mano; el caso completo está en «se deshace en orden». */
  const listo = () => writeFileSync(path.join(estado, "secreto__walisuma-vigilante-url"), JSON.stringify({ etiquetas: "origen=walisuma-alertas" }));

  it("programa una llamada diaria con identidad propia, y repetir la actualiza", () => {
    listo();
    bien(correr("tarea"));
    const r = bien(correr("tarea"));
    const [t] = guardados<{ linea: string }>("tarea");
    expect(t.linea).toContain("--schedule 30 6 * * * --time-zone America/La_Paz --uri https://sitio.example.com/api/tareas/diaria/ --http-method POST");
    expect(t.linea).toContain("--oidc-service-account-email tarea-diaria@walisuma-site-staging.iam.gserviceaccount.com --oidc-token-audience https://sitio.example.com");
    expect(guardados("tarea")).toHaveLength(1);
    expect(r.llamadas.join("\n")).not.toContain("projects add-iam-policy-binding");
  });

  it.each(["404", "200", "308", "403", "000"])("no la programa si la ruta responde %s sin token", (codigo) => {
    listo();
    const r = correr("tarea", [], { codigo });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain(`respondió ${codigo} sin token`);
    expect(guardados("tarea")).toHaveLength(0);
  });

  it("si la ruta deja de rechazar, pausa la tarea que ya existía; al arreglarla, la reanuda", () => {
    const situacion = () => guardados<{ state: string }>("tarea")[0].state;
    listo();
    bien(correr("tarea"));
    for (let i = 0; i < 2; i++) {
      const r = correr("tarea", [], { codigo: "200" });
      expect(r.status).toBe(3);
      expect(r.stderr).toContain("respondió 200 sin token");
      expect(r.stderr).toContain("queda en estado PAUSED");
      expect(situacion()).toBe("PAUSED");
    }
    bien(correr("tarea"));
    expect(situacion()).toBe("ENABLED");
  });

  it.each(["000", "503"])("un fallo de red o del servidor (%s) no pausa una tarea sana", (codigo) => {
    listo();
    bien(correr("tarea"));
    expect(correr("tarea", [], { codigo }).status).toBe(3);
    expect(guardados<{ state: string }>("tarea")[0].state).toBe("ENABLED");
  });

  it.each([
    ["cuenta__tarea-diaria", { descripcion: "otro uso" }],
    ["tarea__walisuma-tarea-diaria", { descripcion: "otro uso", state: "ENABLED" }],
  ])("si %s existe y no la creó, no escribe ni retira nada", (recurso, datos) => {
    listo();
    bien(correr("tarea"));
    writeFileSync(path.join(estado, recurso), JSON.stringify(datos));
    for (const r of [correr("tarea"), correr("tarea", ["--deshacer"])]) {
      expect(r.status).toBe(2);
      expect(r.escrituras).toEqual([]);
    }
    expect(guardados("tarea")).toHaveLength(1);
    expect(guardados("cuenta")).toHaveLength(1);
  });

  it("exige el vigilante", () => {
    expect(correr("tarea").status).toBe(2);
    expect(guardados("cuenta")).toHaveLength(0);
  });

  it("se deshace en orden: tarea, vigilante y alertas", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    bien(correr("tarea"));
    expect(correr("alertas", ["--deshacer"]).status).toBe(2);
    expect(correr("vigilante", ["--deshacer"]).status).toBe(2);
    const r = bien(correr("tarea", ["--deshacer"]));
    expect(r.llamadas.join("\n")).toContain("--remove-env-vars TAREAS_AUDIENCIA,TAREAS_CUENTA --remove-secrets VIGILANTE_URL");
    bien(correr("vigilante", ["--deshacer"]));
    bien(correr("alertas", ["--deshacer"]));
    for (const t of ["tarea", "cuenta", "canal", "politica", "metrica"]) expect(guardados(t), t).toHaveLength(0);
    expect(guardados("secreto")).toHaveLength(1);
  });

  it("en simulación no escribe ni llama a la ruta", () => {
    listo();
    const r = bien(correr("tarea", [], { aplicar: false }));
    expect(r.escrituras).toEqual([]);
    expect(r.llamadas.filter((l) => l.startsWith("curl"))).toEqual([]);
    expect(r.stdout).toContain("se comprobará al aplicar");
    expect(r.stdout).not.toContain("La ruta rechaza");
  });
});

describe("alertas-gcp.sh: seguridad", () => {
  const PIEZAS = ["permisos-cambiados", "secretos-cambiados", "servicio-cambiado"];
  const seguridad = (extra: string[] = [], opciones: Parameters<typeof correr>[2] = {}) => correr("seguridad", extra, opciones);
  const dePagos = () => guardados<Politica>("politica").filter((p) => !PIEZAS.some((x) => p.name.endsWith(`/${x}`)));
  const filtro = (pieza: string) => politica(pieza).conditions[0].conditionMatchedLog!.filter;
  const metodos = (...m: string[]) => `protoPayload.methodName=(${m.map((x) => `"${x}"`).join(" OR ")})`;
  const canalesDeCorreo = () => guardados<Canal>("canal").filter((c) => c.type === "email").map((c) => c.name).sort();

  it.each([
    ["walisuma-site-staging", "staging", "deploy-staging@walisuma-site-staging.iam.gserviceaccount.com"],
    ["walisuma-site", "production", "deploy-production@walisuma-site.iam.gserviceaccount.com"],
  ])("en %s (%s) los filtros son exactos y solo se excluye a la cuenta del pipeline", (proyecto, ambiente, cuenta) => {
    const destino = { proyecto, ambiente };
    bien(correr("alertas", ["--correos-desde", archivo("c", "uno@example.com\n")], destino));
    bien(seguridad([], destino));
    const base = `logName="projects/${proyecto}/logs/cloudaudit.googleapis.com%2Factivity" AND `;
    const sm = "google.cloud.secretmanager.v1.SecretManagerService.";
    const wif = "google.iam.v1.WorkloadIdentityPools.";
    expect(filtro("permisos-cambiados")).toBe(base + metodos(
      "SetIamPolicy", "cloudresourcemanager.v1.projects.setIamPolicy", "cloudresourcemanager.v3.projects.setIamPolicy",
      "google.cloud.run.v1.Services.SetIamPolicy", "google.cloud.run.v2.Services.SetIamPolicy", `${sm}SetIamPolicy`,
      "google.iam.admin.v1.SetIAMPolicy", "google.iam.admin.v1.UpdateRole",
      "google.iam.admin.v1.CreateServiceAccountKey", "google.iam.admin.v1.UploadServiceAccountKey",
      `${wif}CreateWorkloadIdentityPoolProvider`, `${wif}UpdateWorkloadIdentityPoolProvider`,
    ));
    expect(filtro("secretos-cambiados")).toBe(base + metodos(`${sm}AddSecretVersion`, `${sm}EnableSecretVersion`, `${sm}DisableSecretVersion`, `${sm}DestroySecretVersion`, `${sm}DeleteSecret`));
    const borrar = metodos("google.cloud.run.v1.Services.DeleteService", "google.cloud.run.v2.Services.DeleteService");
    const cambiar = metodos("google.cloud.run.v1.Services.ReplaceService", "google.cloud.run.v2.Services.UpdateService");
    expect(filtro("servicio-cambiado")).toBe(`${base}(${borrar} OR (${cambiar} AND NOT protoPayload.authenticationInfo.principalEmail="${cuenta}"))`);
    expect(politica("permisos-cambiados").displayName.startsWith("[STAGING]")).toBe(ambiente === "staging");
  });

  it("crea tres políticas con los canales de correo, sin tocar las demás, y repetirlo no duplica", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const antes = dePagos();
    const r = bien(seguridad());
    expect(r.llamadas.filter((l) => /channels (create|delete)/.test(l))).toEqual([]);
    expect(dePagos()).toEqual(antes);
    for (const pieza of PIEZAS) {
      const p = politica(pieza) as Politica & { userLabels: Record<string, string>; alertStrategy: { autoClose: string } };
      expect([...p.notificationChannels].sort()).toEqual(canalesDeCorreo());
      expect(p.conditions).toHaveLength(1);
      expect(p.alertStrategy).toEqual({ autoClose: "1800s", notificationRateLimit: { period: "300s" } });
      expect(p.userLabels).toEqual({ origen: "walisuma-alertas", pieza });
      expect(p.conditions[0].conditionMatchedLog!.labelExtractors).toEqual({
        metodo: "EXTRACT(protoPayload.methodName)",
        recurso: "EXTRACT(protoPayload.resourceName)",
        cuenta: "EXTRACT(protoPayload.authenticationInfo.principalEmail)",
      });
      expect(filtro(pieza)).not.toContain("severity");
      expect(p.documentation.content).toMatch(/Si alguien del equipo hizo este cambio,\*\* no hay que hacer nada/);
      expect(p.documentation.content).toMatch(/Si nadie lo reconoce:\*\* no borre nada.*equipo técnico y al titular.*Explorador de registros/);
      expect(p.documentation.content).toContain("Puede haber más cambios");
    }
    bien(seguridad());
    expect(guardados("politica")).toHaveLength(9);
  });

  it("cada política lleva su gravedad, para que el correo no diga «No severity»", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    bien(seguridad());
    expect(Object.fromEntries(guardados<Politica>("politica").map((p) => [p.name.split("/").at(-1), p.severity]))).toEqual({
      "pago-revisar": "CRITICAL",
      "pago-sin-registrar": "CRITICAL",
      "permisos-cambiados": "CRITICAL",
      "servicio-cambiado": "CRITICAL",
      "cobro-por-verificar": "ERROR",
      "aviso-pago-fallido": "ERROR",
      "secretos-cambiados": "ERROR",
      "tope-pedidos": "WARNING",
      "prueba-semanal": "WARNING",
    });
  });

  it("sin la pieza alertas se detiene sin escribir", () => {
    const r = seguridad();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Primero aplique la pieza alertas");
    expect(r.escrituras).toEqual([]);
  });

  it("en simulación no crea ni borra", () => {
    bien(alertas());
    const r = bien(seguridad([], { aplicar: false }));
    expect(r.escrituras).toEqual([]);
    expect(r.stdout.match(/\[simulación\] gcloud monitoring policies create/g)).toHaveLength(3);
    bien(seguridad());
    expect(bien(seguridad(["--deshacer"], { aplicar: false })).escrituras).toEqual([]);
    expect(guardados("politica")).toHaveLength(8);
  });

  it("alertas no se deshace antes que seguridad, y deshacer seguridad retira solo lo suyo", () => {
    bien(alertas());
    const antes = dePagos();
    bien(seguridad());
    const r = correr("alertas", ["--deshacer"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Primero deshaga la pieza seguridad");
    expect(r.escrituras).toEqual([]);
    bien(seguridad(["--deshacer"]));
    expect(guardados("politica")).toEqual(antes);
    expect(canalesDeCorreo()).toHaveLength(2);
    bien(correr("alertas", ["--deshacer"]));
    expect(guardados("canal")).toHaveLength(0);
  });

  it("con otra lista, alertas deja las de seguridad con los canales nuevos antes de borrar los viejos", () => {
    bien(alertas());
    bien(seguridad());
    // El gcloud falso rechaza borrar un canal en uso.
    bien(alertas("uno@example.com\ntres@example.com\n"));
    expect(correos()).toEqual(["tres@example.com", "uno@example.com"]);
    for (const pieza of PIEZAS) expect([...politica(pieza).notificationChannels].sort()).toEqual(canalesDeCorreo());
  });

  it("si el cambio de destinatarios se corta al actualizarlas, no se borra ningún canal y repetirlo lo termina", () => {
    bien(alertas());
    bien(seguridad());
    const lista = "uno@example.com\ntres@example.com\n";
    const r = correr("alertas", ["--correos-desde", archivo("c", lista)], { fallo: "alertPolicies/secretos-cambiados" });
    expect(r.status).not.toBe(0);
    expect(r.llamadas.filter((l) => l.includes("channels delete"))).toEqual([]);
    bien(alertas(lista));
    for (const pieza of PIEZAS) expect([...politica(pieza).notificationChannels].sort()).toEqual(canalesDeCorreo());
  });

  it("alertas no crea las de seguridad si nunca se aplicaron", () => {
    bien(alertas());
    bien(alertas());
    expect(guardados("politica")).toHaveLength(5);
  });
});
