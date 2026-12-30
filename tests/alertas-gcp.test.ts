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
if os.environ.get("FALLO") and os.environ["FALLO"] in linea: salir("PERMISSION_DENIED: denied")
def recurso(t, accion, nombre, datos=None):
    r = ruta(t, nombre)
    if accion == "create":
        if os.path.exists(r): salir("ALREADY_EXISTS")
        json.dump(datos or {}, open(r, "w"))
    elif not os.path.exists(r): salir("NOT_FOUND: no existe")
    elif accion == "update" and datos is not None: json.dump(datos, open(r, "w"))
    elif accion == "delete": os.remove(r)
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
elif a[:2] == ["logging", "metrics"]: recurso("metrica", a[2], a[3], {"filtro": op("--log-filter")})
elif a[:3] == ["secrets", "versions", "list"]:
    if os.path.exists(ruta("version", a[3])): print("1")
elif a[:3] == ["secrets", "versions", "add"]: json.dump(open(op("--data-file")).read(), open(ruta("version", a[3]), "w"))
elif a[:2] == ["secrets", "add-iam-policy-binding"]: pass
elif a[0] == "secrets": recurso("secreto", a[1], a[2])
elif a[:2] == ["iam", "service-accounts"]: recurso("cuenta", a[2], a[3].split("@")[0])
elif a[:2] == ["scheduler", "jobs"]: recurso("tarea", a[2], a[4] if a[3] == "http" else a[3], {"linea": linea})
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
  for (const [n, c] of [["gcloud", GCLOUD_FALSO], ["curl", CURL_FALSO]] as const) {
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

function correr(pieza: string, extra: string[] = [], { aplicar = true, ambiente = "staging", fallo = "", codigo = "401" } = {}) {
  const registro = path.join(estado, "registro");
  rmSync(registro, { force: true });
  const r = spawnSync(
    "bash",
    [SCRIPT, "--project", "proyecto-prueba", "--ambiente", ambiente, "--pieza", pieza, ...(aplicar ? ["--aplicar", "--si"] : []), ...extra],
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
    expect(r.stdout.match(/\[simulación\] gcloud monitoring policies create/g)).toHaveLength(3);
    expect(r.stdout + r.stderr).not.toContain("uno@example.com");
  });

  it("crea una política por señal, con los nombres del código y sin correos en la línea de comandos", () => {
    const r = bien(alertas());
    const filtros = ["pago-revisar", "cobro-por-verificar"].map((p) => politica(p).conditions[0].conditionMatchedLog!);
    expect(filtros[0].filter).toBe(
      'resource.type="cloud_run_revision" AND resource.labels.service_name="walisuma-site" AND severity=ERROR AND jsonPayload.alerta="pago_revisar"',
    );
    expect(filtros[1].filter).toContain('jsonPayload.alerta="cobro_por_verificar"');
    expect(Object.keys(filtros[0].labelExtractors).sort()).toEqual(["motivo", "proveedor", "ref", "tx"]);
    expect(politica("cobro-por-verificar").alertStrategy.notificationRateLimit?.period).toBe("3600s");
    expect(politica("pago-revisar").displayName).toMatch(/^\[STAGING\]/);
    expect(guardados<{ filtro: string }>("metrica")[0].filtro).toContain('jsonPayload.alerta="aviso_pago_fallido"');
    for (const p of guardados<Politica>("politica")) expect(p.notificationChannels).toHaveLength(2);
    expect(r.llamadas.join("\n") + r.stdout + r.stderr).not.toMatch(/(uno|dos)@example\.com/);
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

  it("con otra lista, agrega y retira destinatarios hasta que coincida", () => {
    bien(alertas());
    bien(alertas("UNO@example.com\ntres@example.com\n"));
    expect(correos()).toEqual(["tres@example.com", "uno@example.com"]);
    const vivos = guardados<Canal>("canal").map((c) => c.name).sort();
    expect([...politica("pago-revisar").notificationChannels].sort()).toEqual(vivos);
  });

  it("espera a que la métrica nueva esté disponible", () => {
    writeFileSync(path.join(estado, "metrica-lenta"), "");
    bien(alertas());
    expect(politica("aviso-pago-fallido")).toBeDefined();
  });

  it("no toca recursos ajenos y al deshacer retira solo los propios", () => {
    const ajeno = { name: "projects/p/notificationChannels/9", type: "email", labels: { email_address: "ajeno@example.com" } };
    writeFileSync(path.join(estado, "canal__ajeno"), JSON.stringify(ajeno));
    bien(alertas());
    bien(correr("alertas", ["--deshacer"]));
    expect(guardados<Canal>("canal")).toEqual([ajeno]);
    expect(guardados("politica")).toHaveLength(0);
    expect(guardados("metrica")).toHaveLength(0);
    bien(correr("alertas", ["--deshacer"]));
  });

  it("deshacer en simulación no borra", () => {
    bien(alertas());
    const r = bien(correr("alertas", ["--deshacer"], { aplicar: false }));
    expect(r.escrituras).toEqual([]);
    expect(guardados("politica")).toHaveLength(3);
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
    expect(r.stderr).toContain("dentro del repositorio");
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

  it("enlaza la prueba semanal solo a pago_revisar y no muestra las direcciones", () => {
    bien(alertas());
    const r = bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const canal = guardados<Canal>("canal").find((c) => c.type === "webhook_tokenauth")!;
    expect(canal.labels.url).toBe(SEMANAL);
    expect(politica("pago-revisar").notificationChannels).toContain(canal.name);
    expect(politica("aviso-pago-fallido").notificationChannels).not.toContain(canal.name);
    expect(guardados<string>("version")).toEqual([DIARIA]);
    expect(r.llamadas.join("\n") + r.stdout + r.stderr).not.toContain("hc-ping.com");
  });

  it("repetirlo no rota el secreto ni duplica el canal; volver a aplicar alertas conserva el enlace", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    const r = bien(correr("vigilante"));
    expect(r.llamadas.filter((l) => /versions add|channels create/.test(l))).toEqual([]);
    bien(correr("alertas"));
    expect(politica("pago-revisar").notificationChannels).toHaveLength(3);
  });

  it("--renovar reemplaza las dos direcciones", () => {
    bien(alertas());
    bien(correr("vigilante", ["--vigilante-desde", vigilante()]));
    bien(correr("vigilante", ["--renovar", "--vigilante-desde", archivo("v2", `semanal=${OTRA}\ndiaria=${SEMANAL}\n`)]));
    const canales = guardados<Canal>("canal").filter((c) => c.type === "webhook_tokenauth");
    expect(canales.map((c) => c.labels.url)).toEqual([OTRA]);
    expect(guardados<string>("version")).toEqual([SEMANAL]);
  });
});

describe("alertas-gcp.sh: tarea", () => {
  /** Estado que dejan las dos piezas anteriores, escrito a mano; el caso completo está en «se deshace en orden». */
  const listo = () => writeFileSync(path.join(estado, "secreto__walisuma-vigilante-url"), "{}");

  it("programa una llamada diaria con identidad propia, y repetir la actualiza", () => {
    listo();
    bien(correr("tarea"));
    const r = bien(correr("tarea"));
    const [t] = guardados<{ linea: string }>("tarea");
    expect(t.linea).toContain("--schedule 30 6 * * * --time-zone America/La_Paz --uri https://sitio.example.com/api/tareas/diaria/ --http-method POST");
    expect(t.linea).toContain("--oidc-service-account-email tarea-diaria@proyecto-prueba.iam.gserviceaccount.com --oidc-token-audience https://sitio.example.com");
    expect(guardados("tarea")).toHaveLength(1);
    expect(r.llamadas.join("\n")).not.toContain("projects add-iam-policy-binding");
  });

  it.each(["404", "200", "308", "000"])("no la programa si la ruta responde %s sin token", (codigo) => {
    listo();
    const r = correr("tarea", [], { codigo });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain(`respondió ${codigo} sin token`);
    expect(guardados("tarea")).toHaveLength(0);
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
  });
});
