import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { construirConfig } from "../lib/config";

/**
 * Ejecuta infra/gcp/bootstrap-gcp.sh con un `gcloud` falso: ninguna prueba llega a GCP.
 * El falso registra cada llamada y responde a los `describe` según FALLO_SECRETO y FALLO_SERVICIO.
 * De lo que recibe por la entrada estándar al escribir un secreto solo registra la longitud en bytes
 * (línea `stdin <secreto> <bytes>`), nunca el contenido.
 */
const SCRIPT = path.resolve(import.meta.dirname, "../infra/gcp/bootstrap-gcp.sh");

const GCLOUD_FALSO = `#!/usr/bin/env bash
echo "$*" >> "$REGISTRO"
echo "\${CLOUDSDK_CORE_DISABLE_PROMPTS:-sin}" >> "$REGISTRO.preguntas"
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
  "run services describe"*"env[].name"*)
    [[ "$ENV_SERVICIO" == "error" ]] && { echo "ERROR: (gcloud) PERMISSION_DENIED: denied." >&2; exit 1; }
    echo "$ENV_SERVICIO" ;;
  "run services describe"*) fallar "$FALLO_SERVICIO" ;;
  "artifacts repositories describe"*"immutableTags"*) echo "True" ;;
  "projects get-ancestors"*)
    [[ "$ANCESTROS" == "error" ]] && { echo "ERROR: (gcloud) PERMISSION_DENIED: denied." >&2; exit 1; }
    printf 'project\tproyecto-prueba\n%b' "$ANCESTROS" ;;
  "billing projects describe"*) printf '%b\n' "$FACTURACION" ;;
  "billing budgets list"*)
    [[ "$PRESUPUESTOS" == "error" ]] && { echo "ERROR: (gcloud) PERMISSION_DENIED: denied." >&2; exit 1; }
    [[ -z "$PRESUPUESTOS" ]] || echo "$PRESUPUESTOS" ;;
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
  fallos: {
    secreto?: string;
    servicio?: string;
    version?: string;
    ancestros?: string;
    facturacion?: string;
    presupuestos?: string;
    variables?: string;
  } = {},
  modo = "--si",
  extra: string[] = [],
  entrada = "",
  ambiente = "staging",
) {
  const registro = path.join(dir, "registro");
  const r = spawnSync("bash", [SCRIPT, "--project", "proyecto-prueba", "--ambiente", ambiente, modo, ...extra], {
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
      ANCESTROS: fallos.ancestros ?? "organization\t123456789",
      FACTURACION: fallos.facturacion ?? "True\tbillingAccounts/0A1B2C-3D4E5F-6A7B8C",
      PRESUPUESTOS: fallos.presupuestos ?? "",
      ENV_SERVICIO: fallos.variables ?? "APP_ENV",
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

  it("en staging el siguiente paso de WIF lleva --firebase hosting y no --modo", () => {
    const r = correr();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("--ambiente staging --firebase hosting");
    expect(r.stdout).not.toContain("--modo");
  });

  it("crea los tres secretos y el servicio cuando Google confirma que no existen", () => {
    const r = correr({ secreto: "no_existe", servicio: "sin_servicio" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(3);
    esperarValoresGenerados(r);
    expect(r.con("run deploy")).toHaveLength(1);
    // Staging conserva el acceso por allUsers y la tasa fija.
    expect(r.con("run deploy")[0]).toContain("--allow-unauthenticated");
    expect(r.con("run deploy")[0]).toContain("EXCHANGE_RATE_USD_BOB=6.96");
    expect(r.con("run deploy")[0]).toContain("COMMERCE_PROVIDER=seed");
    expect(r.con("run deploy")[0]).not.toContain("--no-invoker-iam-check");
    expect(r.stdout).not.toContain("Environment «production»");
  });

  it("rechaza una URL del sitio que inyecte variables y opciones de Odoo sin --con-odoo", () => {
    for (const extra of [
      ["--site-url", "https://walisuma.example,PAYMENTS_ALLOW_MOCK_IN_PRODUCTION=true"],
      ["--site-url", "http://walisuma.example"],
      ["--odoo-track-stock"],
      ["--odoo-shipping-product-id", "77"],
    ]) {
      const r = correr({}, "--si", extra);
      expect(r.status, extra.join(" ")).toBe(2);
      expect(r.con("services enable"), extra.join(" ")).toHaveLength(0);
    }
    const valida = correr({}, "--si", ["--site-url", "https://walisuma.example"]);
    expect(valida.status, valida.stderr).toBe(0);
    expect(valida.con("run services update")[0]).toContain("SITE_URL=https://walisuma.example");
  });

  it("en staging, actualizar un servicio existente no cambia su acceso", () => {
    const r = correr();
    expect(r.con("run services update")[0]).not.toMatch(/invoker-iam-check|allow-unauthenticated/);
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

const ORG = "123456789";
const CUENTA_FACT = "0A1B2C-3D4E5F-6A7B8C";
const TITULAR = ["--organizacion", ORG, "--cuenta-facturacion", CUENTA_FACT, "--presupuesto", "50"];
const ENVIO = ["--odoo-shipping-product-id", "77"];
const PUBLICADO = ["--odoo-published-field", "is_published"];
const OPERADORES = ["--grupo-operadores", "operadores@novuchat.example"];

/** Producción con Odoo, titular y presupuesto; la clave de Odoo llega por la entrada estándar. */
function correrProduccion(fallos: Parameters<typeof correr>[0] = {}, extra: string[] = [], modo = "--si") {
  return correr({ secreto: "no_existe", servicio: "sin_servicio", ...fallos }, modo, [...ODOO, ...ENVIO, ...PUBLICADO, ...extra], `${CLAVE}\n`, "production");
}

describe("bootstrap-gcp.sh: producción en la cuenta del titular", () => {
  it("exige organización, cuenta de facturación y presupuesto en producción", () => {
    const sinTitular = correr({}, "--si", ODOO, `${CLAVE}\n`, "production");
    expect(sinTitular.status).toBe(2);
    expect(sinTitular.stderr).toContain("--organizacion y --cuenta-facturacion");
    expect(sinTitular.llamadas.filter((l) => l !== "")).toHaveLength(0);

    const sinPresupuesto = correr({}, "--si", [...ODOO, "--organizacion", ORG, "--cuenta-facturacion", CUENTA_FACT], `${CLAVE}\n`, "production");
    expect(sinPresupuesto.status).toBe(2);
    expect(sinPresupuesto.stderr).toContain("--presupuesto");
    expect(sinPresupuesto.con("services enable")).toHaveLength(0);
  });

  it("exige el producto de envío de Odoo en producción y rechaza un id no numérico", () => {
    const sinEnvio = correr({}, "--si", [...ODOO, ...TITULAR], `${CLAVE}\n`, "production");
    expect(sinEnvio.status).toBe(2);
    expect(sinEnvio.stderr).toContain("--odoo-shipping-product-id");
    expect(sinEnvio.con("services enable")).toHaveLength(0);
    for (const id of ["0", "abc", "7,APP_ENV=local"]) {
      const r = correrProduccion({}, [...TITULAR, "--odoo-shipping-product-id", id]);
      expect(r.status, id).toBe(2);
      expect(r.con("services enable"), id).toHaveLength(0);
    }
  });

  it("publica el servicio con --no-invoker-iam-check, sin allUsers, al crearlo y al actualizarlo", () => {
    const nuevo = correrProduccion({}, TITULAR);
    expect(nuevo.status, nuevo.stderr).toBe(0);
    expect(nuevo.con("run deploy")).toHaveLength(1);
    expect(nuevo.con("run deploy")[0]).toContain("--no-invoker-iam-check");

    rmSync(path.join(dir, "registro"));
    const existente = correrProduccion({ servicio: "" }, TITULAR);
    expect(existente.status, existente.stderr).toBe(0);
    expect(existente.con("run deploy")).toHaveLength(0);
    expect(existente.con("run services update")[0]).toContain("--no-invoker-iam-check");
    expect([...nuevo.llamadas, ...existente.llamadas].join("\n")).not.toMatch(/ --allow-unauthenticated|allUsers/);
  });

  it("no genera ni enlaza el secreto del webhook: lo define el proveedor de pago", () => {
    const r = correrProduccion({}, TITULAR);
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create").map((l) => l.split(" ")[2]).sort()).toEqual([
      "walisuma-odoo-api-key",
      "walisuma-order-token-secret",
      "walisuma-revalidate-secret",
    ]);
    expect(r.llamadas.join("\n")).not.toMatch(/payment-webhook|PAYMENT_WEBHOOK/);
    expect(r.stdout).toContain("PAYMENT_WEBHOOK_SECRET no se creó");
  });

  it("toma la tasa de Odoo sin tasa fija y fija el producto de envío; el stock es opcional", () => {
    const r = correrProduccion({}, TITULAR);
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    expect(despliegue).toContain("COMMERCE_PROVIDER=odoo");
    expect(despliegue).toContain("EXCHANGE_RATE_SOURCE=odoo");
    expect(despliegue).not.toContain("EXCHANGE_RATE_USD_BOB");
    expect(despliegue).toMatch(/ODOO_SHIPPING_PRODUCT_ID=77[, ]/);
    expect(despliegue).not.toContain("ODOO_TRACK_STOCK");

    rmSync(path.join(dir, "registro"));
    const conStock = correrProduccion({}, [...TITULAR, "--odoo-track-stock"]);
    expect(conStock.con("run deploy")[0]).toContain("ODOO_TRACK_STOCK=true");
  });

  it("indica que la SA y la lista de secretos van en el Environment production", () => {
    const r = correrProduccion({}, TITULAR);
    expect(r.stdout).toMatch(/Environment «production»[^\n]*\n\s+CLOUD_RUN_SA_PROD=[^\n]*\n\s+CLOUD_RUN_SECRETS/);
  });

  it("no acepta --presupuesto sin --cuenta-facturacion", () => {
    const r = correr({}, "--si", ["--presupuesto", "50"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--presupuesto requiere --cuenta-facturacion");
  });

  it("rechaza un operador que no sea grupo y datos de titular mal formados", () => {
    for (const extra of [
      ["--grupo-operadores", "user:alguien@example.com"],
      ["--organizacion", "organizations/123"],
      ["--cuenta-facturacion", "abc"],
      ["--presupuesto", "0"],
    ]) {
      const r = correrProduccion({}, [...TITULAR, ...extra]);
      expect(r.status, extra.join(" ")).toBe(2);
      expect(r.con("services enable"), extra.join(" ")).toHaveLength(0);
    }
  });

  it("no escribe nada si el proyecto no cuelga de la organización del titular", () => {
    for (const ancestros of ["organization\t999999999", "", "error"]) {
      const r = correrProduccion({ ancestros }, TITULAR);
      expect(r.status, ancestros).toBe(3);
      expect(r.con("services enable"), ancestros).toHaveLength(0);
      expect(r.con("secrets create"), ancestros).toHaveLength(0);
    }
  });

  it("no escribe nada si el proyecto factura a otra cuenta o sin facturación activa", () => {
    for (const facturacion of ["True\tbillingAccounts/FFFFFF-FFFFFF-FFFFFF", `False\tbillingAccounts/${CUENTA_FACT}`, ""]) {
      const r = correrProduccion({ facturacion }, TITULAR);
      expect(r.status, facturacion).toBe(3);
      expect(r.con("services enable"), facturacion).toHaveLength(0);
    }
  });

  it("crea el presupuesto con alertas a 50/90/100 % y por previsión", () => {
    const nuevo = correrProduccion({}, TITULAR);
    expect(nuevo.status, nuevo.stderr).toBe(0);
    const creados = nuevo.con("billing budgets create");
    expect(creados).toHaveLength(1);
    expect(creados[0]).toContain(`--billing-account ${CUENTA_FACT}`);
    expect(creados[0]).toContain("--budget-amount 50USD");
    expect(creados[0]).toContain("percent=1.0,basis=forecasted-spend");
    expect(creados[0]).toContain("--filter-projects projects/proyecto-prueba");
    expect(creados[0]).toContain("--billing-project proyecto-prueba");
    expect(nuevo.con("billing budgets list")[0]).toContain("--billing-project proyecto-prueba");
  });

  it("acepta el grupo y la cuenta de facturación sin importar mayúsculas", () => {
    const r = correrProduccion({}, ["--organizacion", ORG, "--cuenta-facturacion", CUENTA_FACT.toLowerCase(), "--presupuesto", "50",
      "--grupo-operadores", "Operadores@NovuChat.example"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("projects add-iam-policy-binding")[0]).toContain("group:operadores@novuchat.example");
  });

  it("no cambia un presupuesto que ya existe", () => {
    const existente = correrProduccion({ presupuestos: "billingAccounts/x/budgets/1" }, TITULAR);
    expect(existente.status, existente.stderr).toBe(0);
    expect(existente.con("billing budgets create")).toHaveLength(0);
  });

  it("se detiene sin crear el presupuesto si no puede consultarlos", () => {
    const r = correrProduccion({ presupuestos: "error" }, TITULAR);
    expect(r.status).toBe(3);
    expect(r.con("billing budgets create")).toHaveLength(0);
    expect(r.con("secrets create")).toHaveLength(0);
  });

  it("da al grupo operador run.admin y lectura de registros, y solo agregar versiones a la clave de Odoo", () => {
    const r = correrProduccion({}, [...TITULAR, ...OPERADORES]);
    expect(r.status, r.stderr).toBe(0);
    const proyecto = r.con("projects add-iam-policy-binding");
    expect(proyecto.map((l) => l.match(/--role (\S+)/)?.[1]).sort()).toEqual([
      "roles/logging.viewer",
      "roles/monitoring.viewer",
      "roles/run.admin",
    ]);
    for (const l of proyecto) expect(l).toContain("--member group:operadores@novuchat.example");
    const secretos = r.con("secrets add-iam-policy-binding").filter((l) => l.includes("group:"));
    expect(secretos).toHaveLength(1);
    expect(secretos[0]).toMatch(/^secrets add-iam-policy-binding walisuma-odoo-api-key /);
    expect(secretos[0]).toContain("--role roles/secretmanager.secretVersionAdder");
    // Los secretos HMAC generados nunca son escribibles por el operador.
    for (const s of GENERADOS) expect(secretos.join("\n")).not.toContain(s);
    expect(r.llamadas.join("\n")).not.toMatch(/roles\/(owner|editor|secretmanager\.secretAccessor)\b.*group:|group:.*roles\/(owner|editor|secretmanager\.secretAccessor)\b/);
  });

  it("en simulación muestra el plan completo sin escribir y el siguiente paso con --modo A", () => {
    const r = correrProduccion({ presupuestos: "error" }, [...TITULAR, ...OPERADORES], "--simular");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("[simulación] gcloud billing budgets create");
    expect(r.stdout).toContain("[simulación] gcloud projects add-iam-policy-binding");
    expect(r.stdout).toContain("--ambiente prod --modo A");
    expect(r.stdout).toContain("--ambiente prod --modo A --firebase hosting");
    expect(r.stdout).toContain("No se pudieron consultar los presupuestos");
    expect(r.llamadas.join("\n")).not.toMatch(/ (create|add|update|deploy|enable|set-)|add-iam-policy-binding/);
    expect(r.con("stdin ")).toHaveLength(0);
  });
});

describe("bootstrap-gcp.sh: confirmación", () => {
  it("sin --si ni terminal termina con mensaje y sin escribir", () => {
    const r = correr({}, "--region", ["us-east1"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Sin terminal no se puede pedir la confirmación");
    expect(r.con("services enable")).toHaveLength(0);
  });
});

/** Plazo para las pruebas que ejecutan el script varias veces. */
const VARIAS_CORRIDAS = 60_000;
const LOGIN = ["--odoo-login", "web@walisuma.example"];
const SITIO_TURNSTILE = "0x4AAAAAAAclavePublica";
const TURNSTILE = ["--turnstile-site-key", SITIO_TURNSTILE];
const MANEJOQR = ["--manejoqr-url", "https://manejoqr.example.com"];
const SECRETO_TURNSTILE = `0x4AAAAAAA${"s".repeat(27)}`;
const TOKEN_QR = "t".repeat(41);
const AVISO_QR = "w".repeat(43);
const NUEVOS = { secreto: "no_existe", servicio: "sin_servicio" };
const CARGADO = "--webhook-del-proveedor-cargado";
const CON_ANTI_BOT = "APP_ENV;TURNSTILE_SITE_KEY;TURNSTILE_SECRET_KEY";
const CON_PAGO = "APP_ENV;PAYMENT_PROVIDER;MANEJOQR_API_URL;MANEJOQR_API_TOKEN;PAYMENT_WEBHOOK_SECRET";

/** Ni el registro de llamadas (argv de gcloud) ni la salida contienen alguno de los valores. */
function esperarSinValores(r: ReturnType<typeof correr>, valores: string[]) {
  for (const valor of valores) {
    expect(r.llamadas.join("\n")).not.toContain(valor);
    expect(r.stdout + r.stderr).not.toContain(valor);
  }
}

describe("bootstrap-gcp.sh: opciones de Odoo", () => {
  it("usa json2 por omisión y no agrega las variables opcionales", () => {
    const r = correr(NUEVOS, "--si", ODOO, `${CLAVE}\n`);
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    expect(despliegue).toMatch(/ODOO_PROTOCOL=json2[, ]/);
    expect(despliegue).not.toMatch(/ODOO_LOGIN|ODOO_COMPANY_ID|ODOO_PUBLISHED_FIELD|ODOO_EXTRA_IMAGES/);
  });

  it("fija el protocolo, el usuario, la compañía, el campo de publicación y las imágenes extra", () => {
    const r = correr(NUEVOS, "--si", [
      ...ODOO, "--odoo-protocol", "jsonrpc", ...LOGIN,
      "--odoo-company-id", "3", "--odoo-published-field", "website_published", "--odoo-extra-images",
    ], `${CLAVE}\n`);
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    for (const variable of [
      "ODOO_PROTOCOL=jsonrpc", "ODOO_LOGIN=web@walisuma.example", "ODOO_COMPANY_ID=3",
      "ODOO_PUBLISHED_FIELD=website_published", "ODOO_EXTRA_IMAGES=true",
    ]) expect(despliegue).toMatch(new RegExp(`${variable}[, ]`));
  });

  it("rechaza, antes de escribir, opciones mal formadas o sin --con-odoo", () => {
    for (const extra of [
      [...ODOO, "--odoo-protocol", "xmlrpc"],
      [...ODOO, "--odoo-protocol", "jsonrpc"],
      [...ODOO, "--odoo-login", "web,APP_ENV=local"],
      [...ODOO, "--odoo-login", "dos palabras"],
      [...ODOO, "--odoo-company-id", "0"],
      [...ODOO, "--odoo-company-id", "a"],
      [...ODOO, "--odoo-published-field", "Campo1"],
      [...ODOO, "--odoo-published-field", "a,b"],
      ["--odoo-protocol", "json2"],
      LOGIN,
      ["--odoo-company-id", "3"],
      ["--odoo-published-field", "website_published"],
      ["--odoo-extra-images"],
    ]) {
      const r = correr(NUEVOS, "--si", extra, `${CLAVE}\n`);
      expect(r.status, extra.join(" ")).toBe(2);
      expect(r.con("services enable"), extra.join(" ")).toHaveLength(0);
    }
  }, VARIAS_CORRIDAS);
});

describe("bootstrap-gcp.sh: anti-bot y pago", () => {
  it("fija la clave del sitio y guarda la secreta por la entrada estándar", () => {
    const r = correr(NUEVOS, "--si", TURNSTILE, `${SECRETO_TURNSTILE}\n`);
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    expect(despliegue).toContain(`TURNSTILE_SITE_KEY=${SITIO_TURNSTILE}`);
    expect(despliegue).toContain("TURNSTILE_SECRET_KEY=walisuma-turnstile-secret-key:latest");
    expect(r.bytes("walisuma-turnstile-secret-key")).toEqual([SECRETO_TURNSTILE.length]);
    expect(r.con("secrets add-iam-policy-binding walisuma-turnstile-secret-key")[0]).toContain("secretAccessor");
    esperarSinValores(r, [SECRETO_TURNSTILE]);
  });

  it("con ManejoQRSimple pide el token y el secreto de avisos, sin generarlo al azar en staging", () => {
    const r = correr(NUEVOS, "--si", MANEJOQR, `${TOKEN_QR}\n${AVISO_QR}\n`);
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    expect(despliegue).toContain("PAYMENT_PROVIDER=manejoqr,MANEJOQR_API_URL=https://manejoqr.example.com");
    expect(despliegue).toContain("MANEJOQR_API_TOKEN=walisuma-manejoqr-api-token:latest");
    expect(despliegue).toContain("PAYMENT_WEBHOOK_SECRET=walisuma-payment-webhook-secret:latest");
    expect(r.bytes("walisuma-manejoqr-api-token")).toEqual([TOKEN_QR.length]);
    expect(r.bytes("walisuma-payment-webhook-secret")).toEqual([AVISO_QR.length]);
    expect(r.con("secrets create walisuma-payment-webhook-secret")).toHaveLength(1);
    esperarSinValores(r, [TOKEN_QR, AVISO_QR]);
  });

  it("en producción con todo, no repite valores, no amplía el IAM del operador y no avisa faltantes", () => {
    const entrada = `${CLAVE}\n${SECRETO_TURNSTILE}\n${TOKEN_QR}\n${AVISO_QR}\n`;
    const r = correr(NUEVOS, "--si", [...ODOO, ...ENVIO, ...PUBLICADO, ...TITULAR, ...OPERADORES, ...TURNSTILE, ...MANEJOQR], entrada, "production");
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(6);
    expect(r.bytes("walisuma-odoo-api-key")).toEqual([CLAVE.length]);
    expect(r.bytes("walisuma-turnstile-secret-key")).toEqual([SECRETO_TURNSTILE.length]);
    expect(r.bytes("walisuma-manejoqr-api-token")).toEqual([TOKEN_QR.length]);
    expect(r.bytes("walisuma-payment-webhook-secret")).toEqual([AVISO_QR.length]);
    const delOperador = r.con("secrets add-iam-policy-binding").filter((l) => l.includes("group:"));
    expect(delOperador).toHaveLength(1);
    expect(delOperador[0]).toContain("walisuma-odoo-api-key");
    expect(r.stdout).not.toMatch(/FALTA PARA VENDER|PAYMENT_WEBHOOK_SECRET no se creó/);
    esperarSinValores(r, [CLAVE, SECRETO_TURNSTILE, TOKEN_QR, AVISO_QR]);
  });

  it("en producción avisa por separado lo que falta para vender", () => {
    const nada = correrProduccion({}, TITULAR);
    expect(nada.stdout).toContain("FALTA PARA VENDER — anti-bot");
    expect(nada.stdout).toContain("FALTA PARA VENDER — pago");

    const conAntiBot = correr(NUEVOS, "--si", [...ODOO, ...ENVIO, ...PUBLICADO, ...TITULAR, ...TURNSTILE], `${CLAVE}\n${SECRETO_TURNSTILE}\n`, "production");
    expect(conAntiBot.status, conAntiBot.stderr).toBe(0);
    expect(conAntiBot.stdout).not.toContain("FALTA PARA VENDER — anti-bot");
    expect(conAntiBot.stdout).toContain("FALTA PARA VENDER — pago");

    const conPago = correr(NUEVOS, "--si", [...ODOO, ...ENVIO, ...PUBLICADO, ...TITULAR, ...MANEJOQR], `${CLAVE}\n${TOKEN_QR}\n${AVISO_QR}\n`, "production");
    expect(conPago.status, conPago.stderr).toBe(0);
    expect(conPago.stdout).toContain("FALTA PARA VENDER — anti-bot");
    expect(conPago.stdout).not.toMatch(/FALTA PARA VENDER — pago|PAYMENT_WEBHOOK_SECRET no se creó/);
  }, VARIAS_CORRIDAS);

  it("en staging no avisa faltantes para vender", () => {
    expect(correr().stdout).not.toContain("FALTA PARA VENDER");
  });

  it("no pide ni rota los secretos vigentes", () => {
    const r = correr({}, "--si", [...TURNSTILE, ...MANEJOQR, CARGADO], "");
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("stdin ")).toHaveLength(0);
    expect(r.stdout).toContain("debe ser igual al secreto de avisos del proveedor");
    expect(r.stdout).toContain(
      "printf '%s' \"$VALOR\" | gcloud secrets versions add walisuma-manejoqr-api-token --project proyecto-prueba --data-file=-",
    );
  });

  it("agrega la primera versión a los secretos sin versiones", () => {
    const r = correr({ version: "sin" }, "--si", [...TURNSTILE, ...MANEJOQR], `${SECRETO_TURNSTILE}\n${TOKEN_QR}\n${AVISO_QR}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.bytes("walisuma-turnstile-secret-key")).toEqual([SECRETO_TURNSTILE.length]);
    expect(r.bytes("walisuma-manejoqr-api-token")).toEqual([TOKEN_QR.length]);
    expect(r.bytes("walisuma-payment-webhook-secret")).toEqual([AVISO_QR.length]);
    esperarSinValores(r, [SECRETO_TURNSTILE, TOKEN_QR, AVISO_QR]);
  });

  it("en simulación no pide ningún valor ni escribe", () => {
    const r = correr(NUEVOS, "--simular", [...TURNSTILE, ...MANEJOQR]);
    expect(r.status, r.stderr).toBe(0);
    for (const texto of ["la clave secreta de Turnstile", "el token de ManejoQRSimple", "el secreto de los avisos de pago"]) {
      expect(r.stdout).toContain(`se pediría ${texto}`);
    }
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("stdin ")).toHaveLength(0);
  });

  it("rechaza, antes de escribir, claves y direcciones no admitidas", () => {
    for (const extra of [
      ["--turnstile-site-key", "corta"],
      ["--turnstile-site-key", "clave,APP_ENV=local"],
      ["--manejoqr-url", "http://manejoqr.example.com"],
      ["--manejoqr-url", "https://manejoqr.example.com,APP_ENV=local"],
      ["--manejoqr-url", "https://manejoqr .example.com"],
    ]) {
      const r = correr(NUEVOS, "--si", extra);
      expect(r.status, extra.join(" ")).toBe(2);
      expect(r.con("services enable"), extra.join(" ")).toHaveLength(0);
    }
  }, VARIAS_CORRIDAS);

  it("en producción rechaza las claves de prueba de Turnstile, la pública y la secreta", () => {
    for (const prueba of ["1x00000000000000000000AA", "2x00000000000000000000AB", "3x00000000000000000000FF"]) {
      const r = correrProduccion({}, [...TITULAR, "--turnstile-site-key", prueba]);
      expect(r.status, prueba).toBe(2);
      expect(r.con("services enable"), prueba).toHaveLength(0);
    }
    const secreta = "1x0000000000000000000000000000000AA";
    const r = correr(NUEVOS, "--si", [...ODOO, ...ENVIO, ...PUBLICADO, ...TITULAR, ...TURNSTILE], `${CLAVE}\n${secreta}\n`, "production");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("claves de prueba de Turnstile");
    expect(r.con("secrets create walisuma-turnstile-secret-key")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);
    esperarSinValores(r, [secreta]);

    // En staging las claves de prueba se admiten, igual que en lib/config.ts.
    const staging = correr(NUEVOS, "--si", ["--turnstile-site-key", "1x00000000000000000000AA"], `${secreta}\n`);
    expect(staging.status, staging.stderr).toBe(0);
  }, VARIAS_CORRIDAS);

  it("rechaza valores cortos o ausentes sin crear su secreto ni repetirlos", () => {
    const corto = "c".repeat(31);
    for (const [extra, entrada, secreto] of [
      [TURNSTILE, "corta\n", "walisuma-turnstile-secret-key"],
      [TURNSTILE, "", "walisuma-turnstile-secret-key"],
      [MANEJOQR, `${corto}\n`, "walisuma-manejoqr-api-token"],
      [MANEJOQR, `${TOKEN_QR}\n${corto}\n`, "walisuma-payment-webhook-secret"],
    ] as const) {
      const r = correr(NUEVOS, "--si", [...extra], entrada);
      expect(r.status, secreto).toBe(2);
      expect(r.con(`secrets create ${secreto}`), secreto).toHaveLength(0);
      expect(r.con("run "), secreto).toHaveLength(0);
      esperarSinValores(r, [corto]);
      rmSync(path.join(dir, "registro"));
    }
  }, VARIAS_CORRIDAS);

  it("desactiva las preguntas de gcloud", () => {
    const r = correr();
    expect(r.status, r.stderr).toBe(0);
    const vistas = readFileSync(path.join(dir, "registro.preguntas"), "utf8").trim().split("\n");
    // Las primeras llamadas (cuenta y proyecto) son anteriores; las que escriben, no.
    expect(vistas.at(-1)).toBe("1");
    expect(vistas.filter((v) => v === "sin").length).toBeLessThanOrEqual(2);
  });
});

const ENTRADA_COMPLETA = `${CLAVE}\n${SECRETO_TURNSTILE}\n${TOKEN_QR}\n${AVISO_QR}\n`;
const COMPLETA = [...ODOO, ...ENVIO, ...PUBLICADO, ...TITULAR, ...TURNSTILE, ...MANEJOQR];

describe("bootstrap-gcp.sh: avisos según la configuración vigente", () => {
  const existente = (variables: string, modo = "--si") => correrProduccion({ servicio: "", secreto: "", variables }, TITULAR, modo);

  it("no avisa si el servicio existente ya tiene anti-bot y pago, y solo lee nombres", () => {
    const r = existente(`${CON_ANTI_BOT};${CON_PAGO}`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/FALTA PARA VENDER|Revisar —|PAYMENT_WEBHOOK_SECRET no se creó/);
    const lecturas = r.con("run services describe").filter((l) => l.includes("env"));
    expect(lecturas).toHaveLength(1);
    expect(lecturas[0]).toContain("env[].name)");
    expect(r.llamadas.join("\n")).not.toMatch(/env\[\]\.value|format=(json|yaml)|versions access/);
  });

  it("avisa solo lo que le falta al servicio existente", () => {
    const sinPago = existente(CON_ANTI_BOT);
    expect(sinPago.stdout).not.toContain("FALTA PARA VENDER — anti-bot");
    expect(sinPago.stdout).toContain("FALTA PARA VENDER — pago");
    const sinAntiBot = existente(CON_PAGO);
    expect(sinAntiBot.stdout).toContain("FALTA PARA VENDER — anti-bot");
    expect(sinAntiBot.stdout).not.toContain("FALTA PARA VENDER — pago");
  }, VARIAS_CORRIDAS);

  it("con la lectura fallida o en simulación, el aviso es condicional", () => {
    for (const r of [existente("error"), existente(`${CON_ANTI_BOT};${CON_PAGO}`, "--simular")]) {
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("FALTA PARA VENDER");
      expect(r.stdout).toContain("En esta ejecución no se indicó --turnstile-site-key; si no se configuró antes, falta para vender");
      expect(r.stdout).toContain("En esta ejecución no se indicó --manejoqr-url; si no se configuró antes, falta para vender");
    }
  }, VARIAS_CORRIDAS);
});

describe("bootstrap-gcp.sh: protecciones", () => {
  it("en staging no activa ManejoQRSimple con un secreto de avisos vigente sin la confirmación", () => {
    const r = correr({}, "--si", MANEJOQR);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(CARGADO);
    expect(r.stderr).toContain("--project proyecto-prueba");
    expect(r.con("secrets create")).toHaveLength(0);
    expect(r.con("secrets versions add")).toHaveLength(0);
    expect(r.con("run ")).toHaveLength(0);

    const confirmado = correr({}, "--si", [...MANEJOQR, CARGADO]);
    expect(confirmado.status, confirmado.stderr).toBe(0);
    expect(confirmado.con("run services update")[0]).toContain("PAYMENT_PROVIDER=manejoqr");
  }, VARIAS_CORRIDAS);

  it("no acepta la confirmación del webhook sin --manejoqr-url, ni «@» en la dirección, ni la lista de precios 0", () => {
    for (const extra of [
      [CARGADO],
      ["--manejoqr-url", "https://usuario:clave@manejoqr.example.com"],
      [...ODOO.slice(0, -1), "0"],
    ]) {
      const r = correr(NUEVOS, "--si", extra, `${CLAVE}\n`);
      expect(r.status, extra.join(" ")).toBe(2);
      expect(r.con("services enable"), extra.join(" ")).toHaveLength(0);
    }
  }, VARIAS_CORRIDAS);

  it("no muestra los valores aunque se invoque con traza", () => {
    const r = spawnSync("bash", ["-x", SCRIPT, "--project", "proyecto-prueba", "--ambiente", "staging", "--si", ...TURNSTILE], {
      encoding: "utf8",
      input: `${SECRETO_TURNSTILE}\n`,
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, REGISTRO: path.join(dir, "registro"),
        FALLO_SECRETO: "no_existe", FALLO_SERVICIO: "sin_servicio", VERSION_SECRETO: "ENABLED",
      },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(SECRETO_TURNSTILE);
  });
});

describe("bootstrap-gcp.sh: la aplicación acepta lo que configura", () => {
  const FICTICIOS: Record<string, string> = {
    ORDER_TOKEN_SECRET: "o".repeat(64),
    REVALIDATE_SECRET: "r".repeat(64),
    ODOO_API_KEY: CLAVE,
    TURNSTILE_SECRET_KEY: SECRETO_TURNSTILE,
    MANEJOQR_API_TOKEN: TOKEN_QR,
    PAYMENT_WEBHOOK_SECRET: AVISO_QR,
  };
  const pares = (linea: string, opcion: string) =>
    (linea.match(new RegExp(`${opcion} (\\S+)`))?.[1] ?? "").split(",").filter(Boolean).map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)] as const;
    });

  it("las variables de una producción completa pasan construirConfig", () => {
    const r = correr(NUEVOS, "--si", COMPLETA, ENTRADA_COMPLETA, "production");
    expect(r.status, r.stderr).toBe(0);
    const [despliegue] = r.con("run deploy");
    const env = Object.fromEntries([
      ...pares(despliegue, "--set-env-vars"),
      ...pares(r.con("run services update")[0], "--update-env-vars"),
      ...pares(despliegue, "--set-secrets").map(([nombre]) => [nombre, FICTICIOS[nombre]] as const),
    ]);
    const config = construirConfig(env);
    expect(config.APP_ENV).toBe("production");
    expect(config.PAYMENT_PROVIDER).toBe("manejoqr");
    expect(config.TURNSTILE_SITE_KEY).toBe(SITIO_TURNSTILE);
    expect(config.SITE_URL).toBe("https://prueba.example.com");
  });

  it("al actualizar un servicio existente también recibe el pago, el anti-bot y sus secretos", () => {
    const r = correr({ secreto: "no_existe" }, "--si", COMPLETA, ENTRADA_COMPLETA, "production");
    expect(r.status, r.stderr).toBe(0);
    expect(r.con("run deploy")).toHaveLength(0);
    const [actualizacion] = r.con("run services update");
    for (const texto of [
      "PAYMENT_PROVIDER=manejoqr", "MANEJOQR_API_URL=https://manejoqr.example.com", `TURNSTILE_SITE_KEY=${SITIO_TURNSTILE}`,
      "TURNSTILE_SECRET_KEY=walisuma-turnstile-secret-key:latest", "MANEJOQR_API_TOKEN=walisuma-manejoqr-api-token:latest",
      "PAYMENT_WEBHOOK_SECRET=walisuma-payment-webhook-secret:latest",
    ]) expect(actualizacion).toContain(texto);
  });
});

describe("bootstrap-gcp.sh: campo de publicación y avisos de Odoo", () => {
  const produccion = (extra: string[], fallos: Parameters<typeof correr>[0] = NUEVOS, modo = "--si") =>
    correr(fallos, modo, [...ODOO, ...ENVIO, ...TITULAR, ...extra], `${CLAVE}\n`, "production");

  it("en producción se detiene antes de escribir sin el campo de publicación", () => {
    const r = produccion([]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--odoo-published-field");
    expect(r.stderr).toContain("--sin-campo-publicado");
    expect(r.llamadas.filter((l) => l !== "")).toHaveLength(0);
  });

  it("admite --sin-campo-publicado, pero no junto con el campo ni sin --con-odoo", () => {
    const sin = produccion(["--sin-campo-publicado"]);
    expect(sin.status, sin.stderr).toBe(0);
    expect(sin.con("run deploy")[0]).not.toContain("ODOO_PUBLISHED_FIELD");

    rmSync(path.join(dir, "registro"));
    for (const r of [produccion([...PUBLICADO, "--sin-campo-publicado"]), correr(NUEVOS, "--si", ["--sin-campo-publicado"])]) {
      expect(r.status).toBe(2);
      expect(r.con("services enable")).toHaveLength(0);
    }
  }, VARIAS_CORRIDAS);

  it("en staging con Odoo solo avisa", () => {
    const r = correr(NUEVOS, "--si", ODOO, `${CLAVE}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("productos no publicados");
    const conCampo = correr({}, "--si", [...ODOO, ...PUBLICADO]);
    expect(conCampo.stdout).not.toContain("productos no publicados");
  }, VARIAS_CORRIDAS);

  it("en producción avisa, sin detenerse, si faltan la compañía o las imágenes extra", () => {
    const sin = produccion(PUBLICADO);
    expect(sin.status, sin.stderr).toBe(0);
    expect(sin.stdout).toContain("El servicio no tiene ODOO_COMPANY_ID (--odoo-company-id)");
    expect(sin.stdout).toContain("la tasa de cambio puede ser la de otra compañía");
    expect(sin.stdout).toContain("El servicio no tiene ODOO_EXTRA_IMAGES (--odoo-extra-images)");
    expect(sin.stdout).toContain("solo la imagen principal");

    const con = produccion([...PUBLICADO, "--odoo-company-id", "2", "--odoo-extra-images"]);
    const vigente = produccion(PUBLICADO, { servicio: "", secreto: "", variables: "APP_ENV;ODOO_COMPANY_ID;ODOO_EXTRA_IMAGES" });
    for (const r of [con, vigente]) {
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toMatch(/--odoo-company-id|--odoo-extra-images/);
    }
  }, VARIAS_CORRIDAS);
});
