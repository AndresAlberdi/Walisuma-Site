import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { avisoValido, ErrorLibelula, idIntento, leerIntento, LibelulaClient, rutaAviso } from "@/lib/payments/libelula";
import { LibelulaFalso } from "./libelula-falso";

const APPKEY = "llave-de-prueba-ficticia";
const SECRETO = "secreto-ficticio-de-pruebas-0123456789";
const AHORA = Date.parse("2026-12-30T15:00:00Z"); // 11:00 en Bolivia
const INTENTO = "s.S00012.118320.20261230";
const solicitud = {
  orderRef: "S00012",
  amountBob: 1183.2,
  email: "clienta@example.com",
  expiresInMinutes: 30,
  siteUrl: "https://walisuma.bo",
};

let falso: LibelulaFalso;
let registro: ReturnType<typeof vi.spyOn>;
const cliente = (extra: Partial<ConstructorParameters<typeof LibelulaClient>[0]> = {}) =>
  new LibelulaClient({ appkey: APPKEY, secretoAviso: SECRETO, ambiente: "staging", fetch: falso.fetch, reloj: () => AHORA, ...extra });

beforeEach(() => {
  falso = new LibelulaFalso(APPKEY);
  registro = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => registro.mockRestore());

describe("identificador del intento", () => {
  it("es determinista y reversible, también con «/» en la referencia", () => {
    expect(idIntento("staging", "S00012", 1183.2, "2026-12-30")).toBe(INTENTO);
    expect(leerIntento("staging", INTENTO)).toEqual({ orderRef: "S00012", centavos: 118320, vence: "2026-12-30" });
    expect(leerIntento("local", idIntento("local", "WEB/2026/7", 10, "2026-12-30"))?.orderRef).toBe("WEB/2026/7");
    expect(leerIntento("staging", "cualquier cosa")).toBeNull();
  });
  it("cambia con el monto, el vencimiento y el ambiente", () => {
    expect(idIntento("staging", "S00012", 1183.21, "2026-12-30")).not.toBe(INTENTO);
    expect(idIntento("staging", "S00012", 1183.2, "2026-12-31")).not.toBe(INTENTO);
    expect(leerIntento("production", INTENTO)).toBeNull();
  });
  it("pasa a centavos sin perder uno por coma flotante", () => {
    expect(leerIntento("staging", idIntento("staging", "S00012", 1.15, "2026-12-30"))?.centavos).toBe(115);
    expect(leerIntento("staging", idIntento("staging", "S00012", 19.99, "2026-12-30"))?.centavos).toBe(1999);
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rechaza el monto %s", (m) => {
    expect(() => idIntento("staging", "S00012", m, "2026-12-30")).toThrow(RangeError);
  });
  it("rechaza una referencia de pedido inválida", () => {
    expect(() => idIntento("staging", "S 12?", 10, "2026-12-30")).toThrow(RangeError);
  });
});

describe("crearCobro", () => {
  it("registra la deuda en BOB y devuelve la URL de la pasarela", async () => {
    const c = await cliente().crearCobro(solicitud);
    expect(c).toEqual({ transactionId: INTENTO, redirectUrl: "https://pagos.libelula.bo/?id=1", expiresAt: "2026-12-31T03:59:59.000Z" });
    const { url, init, cuerpo } = falso.llamadas[0]!;
    expect(url).toBe("https://api.libelula.bo/rest/deuda/registrar");
    expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { "content-type": "application/json" } });
    expect(cuerpo).toMatchObject({ identificador: INTENTO, moneda: "BOB", fecha_vencimiento: "2026-12-30", emite_factura: false });
    expect(cuerpo.lineas_detalle_deuda).toEqual([{ concepto: "Pedido S00012", cantidad: 1, costo_unitario: 1183.2 }]);
  });

  it("envía solo el correo como dato personal", async () => {
    await cliente().crearCobro(solicitud);
    expect(Object.keys(falso.llamadas[0]!.cuerpo).sort()).toEqual(
      ["appkey", "callback_url", "descripcion", "email_cliente", "emite_factura", "fecha_vencimiento", "identificador", "lineas_detalle_deuda", "moneda", "url_retorno"],
    );
  });

  it("el aviso y el retorno son direcciones distintas, y el aviso lleva firma propia", async () => {
    await cliente().crearCobro(solicitud);
    const { callback_url, url_retorno } = falso.llamadas[0]!.cuerpo;
    expect(callback_url).toBe(`https://walisuma.bo${rutaAviso(INTENTO, SECRETO)}`);
    expect(url_retorno).toBe("https://walisuma.bo/pago/pedido/S00012/?retorno=tarjeta");
  });

  it.each(["existente", "error", "silencioso"] as const)("un reintento recupera la misma deuda (duplicado: %s)", async (modo) => {
    falso.duplicado = modo;
    const a = await cliente().crearCobro(solicitud);
    const b = await cliente().crearCobro(solicitud);
    expect(b).toEqual(a);
    expect(falso.deudas.size).toBe(1);
  });

  it.each([
    ["2026-12-31T03:45:00Z", "2026-12-31"], // 23:45 en Bolivia + 30 min
    ["2026-12-31T01:00:00Z", "2026-12-30"], // 21:00 en Bolivia; en UTC ya es 31
  ])("a las %s vence el %s", async (ahora, vence) => {
    await cliente({ reloj: () => Date.parse(ahora) }).crearCobro(solicitud);
    expect(falso.llamadas[0]!.cuerpo.fecha_vencimiento).toBe(vence);
  });

  it("cerca de medianoche reutiliza el intento vigente en vez de abrir otra deuda", async () => {
    const a = await cliente({ reloj: () => Date.parse("2026-12-31T03:20:00Z") }).crearCobro(solicitud);
    const tarde = cliente({ reloj: () => Date.parse("2026-12-31T03:35:00Z") });
    expect(await tarde.crearCobro({ ...solicitud, intentoVigente: a.transactionId })).toEqual(a);
    expect(falso.deudas.size).toBe(1);
  });

  it("abre otra deuda si la vigente venció o es por otro monto, y ninguna si ya se pagó", async () => {
    const { transactionId: intentoVigente } = await cliente().crearCobro(solicitud);
    expect((await cliente().crearCobro({ ...solicitud, amountBob: 1200, intentoVigente })).transactionId).toBe("s.S00012.120000.20261230");
    falso.deudas.get(intentoVigente)!.deuda_expirada = true;
    const manana = cliente({ reloj: () => AHORA + 86_400_000 });
    expect((await manana.crearCobro({ ...solicitud, intentoVigente })).transactionId).toBe("s.S00012.118320.20261231");
    falso.pagar(intentoVigente);
    await expect(manana.crearCobro({ ...solicitud, amountBob: 1200, intentoVigente })).rejects.toMatchObject({ codigo: "YA_PAGADA" });
  });

  it.each(["s.S00099.118320.20261230", `libelula:${INTENTO}`, "p.S00012.118320.20261230"])(
    "rechaza un intento vigente que no es de esta orden o no se entiende: %s",
    async (intentoVigente) => {
      await expect(cliente().crearCobro({ ...solicitud, intentoVigente })).rejects.toMatchObject({ codigo: "INTENTO_INVALIDO" });
      expect(falso.llamadas).toHaveLength(0);
    },
  );

  it("no reutiliza ni duplica una deuda de otro día que Libélula no marca vencida", async () => {
    const { transactionId: intentoVigente } = await cliente().crearCobro(solicitud);
    const manana = cliente({ reloj: () => AHORA + 86_400_000 });
    await expect(manana.crearCobro({ ...solicitud, intentoVigente })).rejects.toMatchObject({ codigo: "VENCIMIENTO_DUDOSO" });
    expect(falso.deudas.size).toBe(1);
  });

  it("exige https en la dirección del sitio", async () => {
    await expect(cliente().crearCobro({ ...solicitud, siteUrl: "http://walisuma.bo" })).rejects.toThrow("https");
    expect(falso.llamadas).toHaveLength(0);
  });

  it("codifica la referencia con «/» en el aviso y en el retorno", async () => {
    await cliente().crearCobro({ ...solicitud, orderRef: "WEB/2026/7" });
    const { callback_url, url_retorno } = falso.llamadas[0]!.cuerpo;
    expect(callback_url).toContain("/libelula/s.WEB%3A2026%3A7.118320.20261230/");
    expect(url_retorno).toContain("/pago/pedido/WEB%2F2026%2F7/");
  });

  it.each(["existente", "silencioso"] as const)("no ofrece pagar de nuevo una deuda ya pagada (%s)", async (modo) => {
    falso.duplicado = modo;
    await cliente().crearCobro(solicitud);
    falso.pagar(INTENTO);
    await expect(cliente().crearCobro(solicitud)).rejects.toMatchObject({ status: 409, codigo: "YA_PAGADA" });
  });

  it.each([{ valor_total: 1 }, { moneda: "USD" }, { deuda_expirada: true }])("rechaza una deuda existente distinta: %o", async (cambio) => {
    await cliente().crearCobro(solicitud);
    Object.assign(falso.deudas.get(INTENTO)!, cambio);
    await expect(cliente().crearCobro(solicitud)).rejects.toMatchObject({ status: 503, codigo: "DEUDA_DISTINTA" });
  });

  it.each([
    "http://pagos.libelula.bo/?id=",
    "https://libelula.bo.ejemplo.com/?id=",
    "https://falsalibelula.bo/?id=",
    "https://libelula.bo@ejemplo.com/?id=",
    "https://usuario@libelula.bo/?id=",
    "javascript:alert(1)//",
    "",
  ])("no redirige a «%s»", async (url) => {
    falso.urlPasarela = url;
    await expect(cliente().crearCobro(solicitud)).rejects.toMatchObject({ codigo: "URL_NO_ADMITIDA" });
  });
});

describe("getStatus", () => {
  beforeEach(async () => {
    await cliente().crearCobro(solicitud);
  });

  it("pendiente, vencida y pagada", async () => {
    expect(await cliente().getStatus(INTENTO)).toEqual({ transactionId: INTENTO, orderRef: "S00012", status: "pending" });
    falso.deudas.get(INTENTO)!.deuda_expirada = true;
    expect((await cliente().getStatus(INTENTO)).status).toBe("expired");
    falso.pagar(INTENTO);
    expect(await cliente().getStatus(INTENTO)).toEqual({
      transactionId: INTENTO, orderRef: "S00012", status: "paid", paidAt: "2026-12-30T14:15:00.000Z", amountBob: 1183.2, requestedBob: 1183.2,
    });
  });

  it("solo informa la hora de pago si vino, con o sin segundos", async () => {
    falso.pagar(INTENTO, "2026-12-30 10:15");
    expect((await cliente().getStatus(INTENTO)).paidAt).toBe("2026-12-30T14:15:00.000Z");
    for (const fecha of ["2026-12-30", "2026-99-99 10:15:00", null]) {
      falso.deudas.get(INTENTO)!.fecha_pago = fecha;
      expect(await cliente().getStatus(INTENTO)).toMatchObject({ status: "paid", paidAt: undefined });
    }
  });

  it("lee sin perder un centavo un monto que la coma flotante redondea hacia abajo", async () => {
    const { transactionId } = await cliente().crearCobro({ ...solicitud, amountBob: 19.99 });
    falso.pagar(transactionId);
    expect(await cliente().getStatus(transactionId)).toMatchObject({ status: "paid", amountBob: 19.99 });
  });

  it("acepta una respuesta con marca BOM", async () => {
    const datos = falso.deudas.get(INTENTO);
    falso.proxima = () => new Response(`\uFEFF${JSON.stringify({ error: 0, datos })}`);
    expect((await cliente().getStatus(INTENTO)).status).toBe("pending");
  });

  it("no da por pagado un cobro por otro monto: lo informa para revisión", async () => {
    falso.pagar(INTENTO);
    falso.deudas.get(INTENTO)!.valor_total = 1;
    expect(await cliente().getStatus(INTENTO)).toMatchObject({ status: "pending", inReview: true, amountBob: 1, requestedBob: 1183.2 });
  });

  it("no consulta un intento de otro ambiente", async () => {
    await expect(cliente({ ambiente: "production" }).getStatus(INTENTO)).rejects.toMatchObject({ codigo: "INTENTO_INVALIDO" });
  });

  it("no da por pagado un cobro en otra moneda ni informa su monto como bolivianos", async () => {
    falso.pagar(INTENTO);
    falso.deudas.get(INTENTO)!.moneda = "USD";
    const p = await cliente().getStatus(INTENTO);
    expect(p).toMatchObject({ status: "pending", inReview: true, requestedBob: 1183.2 });
    expect(p.amountBob).toBeUndefined();
  });

  it("rechaza la respuesta de otra deuda", async () => {
    falso.deudas.get(INTENTO)!.identificador = "S00099.100.20261230";
    await expect(cliente().getStatus(INTENTO)).rejects.toMatchObject({ codigo: "DEUDA_AJENA" });
  });

  it("no consulta un identificador sin la forma esperada", async () => {
    const antes = falso.llamadas.length;
    await expect(cliente().getStatus("x")).rejects.toMatchObject({ status: 400 });
    expect(falso.llamadas).toHaveLength(antes);
  });

  it.each([
    ["corte de red", () => Promise.reject(new Error("ECONNRESET")), "SIN_RESPUESTA"],
    ["respuesta que no es JSON", () => new Response("<html>"), "RESPUESTA_ILEGIBLE"],
    ["respuesta enorme", () => new Response(`{"error":0,"x":"${"a".repeat(300_000)}"}`), "RESPUESTA_ILEGIBLE"],
    ["error HTTP con HTML", () => new Response("<html>", { status: 502 }), "HTTP"],
    ["error HTTP", () => Response.json({ error: 0 }, { status: 500 }), "HTTP"],
    ["sin campo error", () => Response.json({ datos: {} }), "RESPUESTA_INVALIDA"],
    ["pagado ambiguo", () => Response.json({ error: 0, datos: { pagado: "quizás" } }), "RESPUESTA_INVALIDA"],
    ["error de la pasarela", () => Response.json({ error: true, mensaje: "x" }), "CONSULTA_RECHAZADA"],
  ])("ante %s lanza un error y no un estado", async (_n, respuesta, codigo) => {
    falso.proxima = respuesta;
    const e = await cliente().getStatus(INTENTO).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorLibelula);
    expect(e).toMatchObject({ status: 503, codigo });
  });

  it("corta la espera al vencer el tiempo", async () => {
    let senal: AbortSignal | null | undefined;
    const colgado: typeof fetch = (_u, init) =>
      new Promise((_r, rechazar) => {
        senal = init?.signal;
        senal?.addEventListener("abort", () => rechazar(senal?.reason));
      });
    await expect(cliente({ fetch: colgado, timeoutMs: 20 }).getStatus(INTENTO)).rejects.toMatchObject({ codigo: "SIN_RESPUESTA" });
    expect(senal?.aborted).toBe(true);
  });
});

describe("aviso", () => {
  const firma = rutaAviso(INTENTO, SECRETO).split("/").at(-2)!;
  it("acepta solo la firma de ese intento con ese secreto", () => {
    expect(avisoValido(INTENTO, firma, SECRETO)).toBe(true);
    expect(avisoValido("s.S00013.118320.20261230", firma, SECRETO)).toBe(false);
    expect(avisoValido(INTENTO, firma, `${SECRETO}x`)).toBe(false);
    expect(avisoValido(INTENTO, "", SECRETO)).toBe(false);
    expect(avisoValido(INTENTO, "é".repeat(64), SECRETO)).toBe(false);
  });
});

describe("conexión con el sitio", () => {
  it("con la tarjeta configurada, la compra recibe una sola instancia y reconoce sus cobros", async () => {
    for (const [k, v] of Object.entries({
      SITE_URL: "https://local.walisuma.test", CARD_PAYMENT_PROVIDER: "libelula", LIBELULA_APPKEY: APPKEY, LIBELULA_AVISO_SECRETO: SECRETO,
      LIBELULA_MODO: "pruebas", LIBELULA_APPKEY_SHA256: createHash("sha256").update(APPKEY).digest("hex"),
    })) vi.stubEnv(k, v);
    vi.resetModules();
    try {
      const { dependencias } = await import("@/lib/checkout");
      const d = dependencias();
      expect(d.tarjeta?.siteUrl).toBe("https://local.walisuma.test");
      expect(d.proveedorPago!("libelula")).toBe(d.tarjeta!.proveedor);
      expect(dependencias().tarjeta).toBe(d.tarjeta);
      expect(d.proveedorPago!("mock")).toBe(d.payments);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("configuración y registro", () => {
  it("exige https, llave y un secreto suficiente", () => {
    expect(() => cliente({ baseUrl: "http://api.libelula.bo" })).toThrow("https");
    expect(() => cliente({ appkey: "" })).toThrow("appkey");
    expect(() => cliente({ secretoAviso: "corto" })).toThrow("32");
  });
  it("no deja la llave ni el correo en el registro ni en el mensaje al cliente", async () => {
    falso.proxima = () => Response.json({ error: 1, mensaje: `Llave ${APPKEY} de ${solicitud.email} rechazada` });
    const e = (await cliente().crearCobro(solicitud).catch((x: unknown) => x)) as Error;
    const salida = JSON.stringify(registro.mock.calls) + e.message;
    expect(salida).toContain("[llave]");
    expect(salida).not.toContain(APPKEY);
    expect(salida).not.toContain(solicitud.email);
  });
  it("recorta un mensaje largo de la pasarela", async () => {
    falso.proxima = () => Response.json({ error: 1, mensaje: "z".repeat(100_000) });
    await cliente().getStatus(INTENTO).catch(() => {});
    expect(JSON.stringify(registro.mock.calls).length).toBeLessThan(600);
  });
});
