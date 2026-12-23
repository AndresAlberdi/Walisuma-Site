import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Ejecuta infra/gcp/bootstrap-gcp.sh con un `gcloud` falso: ninguna prueba llega a GCP.
 * El falso registra cada llamada y responde a los `describe` según FALLO_SECRETO y FALLO_SERVICIO.
 * De lo que recibe por la entrada estándar al escribir un secreto solo registra la longitud en bytes
 * (línea `stdin <secreto> <bytes>`), nunca el contenido.
 */
const SCRIPT = path.resolve(import.meta.dirname, "../infra/gcp/bootstrap-gcp.sh");

const GCLOUD_FALSO = `#!/usr/bin/env bash
echo "$*" >> "$REGISTRO"
# Consume toda la entrada (evita SIGPIPE bajo pipefail) y registra solo su longitud.
medir() { echo "stdin $1 $(wc -c | tr -d '[:space:]')" >> "$REGISTRO"; }
fallar() {
  case "$1" in
    no_existe) echo "ERROR: (gcloud) NOT_FOUND: not found." >&2; exit 1 ;;
    sin_servicio) echo "ERROR: (gcloud.run.services.describe) Cannot find service [x]" >&2; exit 1 ;;
    permiso) echo "ERROR: (gcloud) PERMISSION_DENIED: denied (or it may not exist)." >&2; exit 1 ;;
    api_deshabilitada) echo "ERROR: (gcloud) PERMISSION_DENIED: API has not been used in project 1 before or it is disabled. reason: SERVICE_DISABLED" >&2; exit 1 ;;
    transitorio)
      if [[ ! -e "$REGISTRO.fallo" ]]; then touch "$REGISTRO.fallo"; echo "ERROR: UNAVAILABLE" >&2; exit 1; fi ;;
  esac
}
case "$*" in
  "auth list"*) echo "prueba@example.com" ;;
  "secrets versions list"*)
    case "$VERSION_SECRETO" in
      sin) ;;
      error) echo "ERROR: (gcloud) PERMISSION_DENIED: denied." >&2; exit 1 ;;
      *) echo "$VERSION_SECRETO" ;;
    esac ;;
  "secrets versions add"*) medir "$4" ;;
  "secrets describe"*) fallar "$FALLO_SECRETO" ;;
  "secrets create"*) medir "$3" ;;
  "run services describe"*"status.url"*) echo "https://prueba.example.com" ;;
  "run services describe"*) fallar "$FALLO_SERVICIO" ;;
  "artifacts repositories describe"*"immutableTags"*) echo "True" ;;
esac
exit 0
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "bootstrap-"));
  writeFileSync(path.join(dir, "gcloud"), GCLOUD_FALSO);
  chmodSync(path.join(dir, "gcloud"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ODOO = ["--con-odoo", "--odoo-url", "https://erp.example.com", "--odoo-db", "walisuma", "--odoo-pricelist-id", "1"];
const CLAVE = "k".repeat(40);
const GENERADOS = ["walisuma-order-token-secret", "walisuma-payment-webhook-secret", "walisuma-revalidate-secret"];

function correr(
  fallos: { secreto?: string; servicio?: string; version?: string } = {},
  modo = "--si",
  extra: string[] = [],
  entrada = "",
) {
  const registro = path.join(dir, "registro");
  const r = spawnSync("bash", [SCRIPT, "--project", "proyecto-prueba", "--ambiente", "staging", modo, ...extra], {
    encoding: "utf8",
    input: entrada,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      REGISTRO: registro,
      ESPERA_REINTENTO: "0",
      FALLO_SECRETO: fallos.secreto ?? "",
      FALLO_SERVICIO: fallos.servicio ?? "",
      VERSION_SECRETO: fallos.version ?? "ENABLED",
    },
  });
  const llamadas = existsSync(registro) ? readFileSync(registro, "utf8").split("\n") : [];
  return {
    ...r,
    llamadas,
    con: (inicio: string) => llamadas.filter((l) => l.startsWith(inicio)),
    /** Bytes recibidos por la entrada estándar en cada escritura de ese secreto. */
    bytes: (secreto: string) =>
      llamadas.filter((l) => l.startsWith(`stdin ${secreto} `)).map((l) => Number(l.split(" ")[2])),
  };
}

/** Cada secreto generado recibió una sola escritura con un valor de al menos 32 bytes. */
function esperarValoresGenerados(r: ReturnType<typeof correr>) {
  for (const secreto of GENERADOS) {
    expect(r.bytes(secreto), secreto).toHaveLength(1);
    expect(r.bytes(secreto)[0], secreto).toBeGreaterThanOrEqual(32);
  }
}

describe("bootstrap-gcp.sh: existencia de recursos", () => {
  it("no toca los secretos ni la imagen si todo existe", () => {
    const r = correr();
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("run deploy")).toHaveLength(0);
  });

  it("crea los tres secretos y el servicio cuando Google confirma que no existen", () => {
    const r = correr({ secreto: "no_existe", servicio: "sin_servicio" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(3);
    esperarValoresGenerados(r);
    expect(r.con("run deploy")).toHaveLength(1);
  });

  it("reintenta un fallo transitorio sin rotar el secreto", () => {
    const r = correr({ secreto: "transitorio" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
  });

  it("se detiene, sin crear ni rotar, si no puede consultar un secreto", () => {
    const r = correr({ secreto: "permiso" });
    expect(r.status).toBe(3);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);
  });

  it("se detiene, sin desplegar la imagen provisional, si no puede consultar el servicio", () => {
    const r = correr({ servicio: "permiso" });
    expect(r.status).toBe(3);
    expect(r.con("run deploy")).toHaveLength(0);
  });

  it("en simulación muestra el plan de un proyecto nuevo con las API sin habilitar, sin escribir", () => {
    const r = correr({ secreto: "api_deshabilitada", servicio: "api_deshabilitada" }, "--simular");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("[simulación] gcloud secrets create walisuma-order-token-secret");
    expect(r.stdout).toContain("[simulación] gcloud run deploy walisuma-site");
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("stdin ")).toHaveLength(0);
    expect(r.con("run deploy")).toHaveLength(0);
  });

  it("en simulación con Odoo no pide la clave y termina sin terminal", () => {
    const r = correr({ secreto: "no_existe", servicio: "sin_servicio" }, "--simular", ODOO);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("[simulación] gcloud secrets create walisuma-odoo-api-key");
    expect(r.stdout).toContain("se pediría la clave API de Odoo");
    expect(r.stdout).toContain("COMMERCE_PROVIDER=odoo");
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("stdin ")).toHaveLength(0);
  });

  it("con Odoo crea cuatro secretos y no deja la clave en el registro ni en la salida", () => {
    const r = correr({ secreto: "no_existe", servicio: "sin_servicio" }, "--si", ODOO, `${CLAVE}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(4);
    expect(r.bytes("walisuma-odoo-api-key")).toEqual([CLAVE.length]);
    esperarValoresGenerados(r);
    expect(r.llamadas.join("\n")).not.toContain(CLAVE);
    expect(r.stdout + r.stderr).not.toContain(CLAVE);
  });

  it("con Odoo y sin poder leer la clave termina con mensaje y código 2, sin crear su secreto", () => {
    const r = correr({ secreto: "no_existe", servicio: "sin_servicio" }, "--si", ODOO, "");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("No se pudo leer la clave API de Odoo");
    expect(r.con("secrets create walisuma-odoo-api-key")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);
  });

  it("agrega la primera versión a un secreto existente sin versiones", () => {
    const r = correr({ version: "sin" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets versions add")).toHaveLength(3);
    expect(r.con("secrets create")).toHaveLength(0);
    esperarValoresGenerados(r);
    expect(r.stdout).toContain("existía sin versiones");
  });

  it("en simulación muestra la versión que agregaría, sin escribir", () => {
    const r = correr({ version: "sin" }, "--simular");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("[simulación] gcloud secrets versions add walisuma-order-token-secret");
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("stdin ")).toHaveLength(0);
  });

  it("se detiene si la última versión está deshabilitada", () => {
    const r = correr({ version: "DISABLED" });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("DISABLED");
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);
  });

  it("se detiene, sin crear ni agregar, si no puede consultar las versiones", () => {
    const r = correr({ version: "error" });
    expect(r.status).toBe(3);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);
  });

  it("con Odoo, un secreto sin versiones de la clave recibe la clave leída", () => {
    const r = correr({ version: "sin" }, "--si", ODOO, `${CLAVE}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets versions add")).toHaveLength(4);
    expect(r.con("secrets versions add walisuma-odoo-api-key")).toHaveLength(1);
    expect(r.bytes("walisuma-odoo-api-key")).toEqual([CLAVE.length]);
    esperarValoresGenerados(r);
    expect(r.llamadas.join("\n")).not.toContain(CLAVE);
    expect(r.stdout + r.stderr).not.toContain(CLAVE);
  });
});
