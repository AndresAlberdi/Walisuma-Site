import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { avisoValido, ErrorLibelula, fechaBolivia, idIntento, LibelulaClient, ordenDeIntento, rutaAviso } from "@/lib/payments/libelula";
import { LibelulaFalso } from "./libelula-falso";

const APPKEY = "llave-de-prueba-ficticia";
const SECRETO = "secreto-ficticio-de-pruebas-0123456789";
const AHORA = Date.parse("2026-12-30T15:00:00Z"); // 11:00 en Bolivia
const INTENTO = "S00012.118320.20261230";
const solicitud = {
  orderRef: "S00012",
  amountBob: 1183.2,
  email: "clienta@example.com",
  expiresInMinutes: 30,
  siteUrl: "https://walisuma.bo",
  returnUrl: "https://walisuma.bo/pago/pedido/S00012/?retorno=tarjeta",
};

let falso: LibelulaFalso;
let registro: ReturnType<typeof vi.spyOn>;
const cliente = (extra: Partial<ConstructorParameters<typeof LibelulaClient>[0]> = {}) =>
  new LibelulaClient({ appkey: APPKEY, secretoAviso: SECRETO, fetch: falso.fetch, reloj: () => AHORA, ...extra });

beforeEach(() => {
  falso = new LibelulaFalso(APPKEY);
  registro = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => registro.mockRestore());

describe("identificador del intento", () => {
  it("es determinista y reversible, también con «/» en la referencia", () => {
    expect(idIntento("S00012", 1183.2, "2026-12-30")).toBe(INTENTO);
    expect(ordenDeIntento(idIntento("WEB/2026/7", 10, "2026-12-30"))).toBe("WEB/2026/7");
    expect(ordenDeIntento("cualquier cosa")).toBeNull();
  });
  it("cambia si cambian el monto o el vencimiento", () => {
    expect(idIntento("S00012", 1183.21, "2026-12-30")).not.toBe(INTENTO);
    expect(idIntento("S00012", 1183.2, "2026-12-31")).not.toBe(INTENTO);
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rechaza el monto %s", (m) => {
    expect(() => idIntento("S00012", m, "2026-12-30")).toThrow(RangeError);
  });
  it("rechaza una referencia de pedido inválida", () => {
    expect(() => idIntento("S 12?", 10, "2026-12-30")).toThrow(RangeError);
  });
  it("usa el día de Bolivia y no el de UTC", () => {
    expect(fechaBolivia(Date.parse("2026-12-31T03:59:59Z"))).toBe("2026-12-30");
    expect(fechaBolivia(Date.parse("2026-12-31T04:00:00Z"))).toBe("2026-12-31");
  });
});

describe("crearCobro", () => {
  it("registra la deuda en BOB y devuelve la URL de la pasarela", async () => {
    const c = await cliente().crearCobro(solicitud);
    expect(c).toEqual({ transactionId: INTENTO, redirectUrl: "https://pagos.libelula.bo/?id=1", expiresAt: "2026-12-31T03:59:59.000Z" });
    const { url, init, cuerpo } = falso.llamadas[0]!;
    expect(url).toBe("https://api.libelula.bo/rest/deuda/registrar");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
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
    expect(url_retorno).toBe(solicitud.returnUrl);
  });

  it.each(["existente", "error"] as const)("un reintento recupera la misma deuda (duplicado: %s)", async (modo) => {
    falso.duplicado = modo;
    const a = await cliente().crearCobro(solicitud);
    const b = await cliente().crearCobro(solicitud);
    expect(b).toEqual(a);
    expect(falso.deudas.size).toBe(1);
  });

  it("no ofrece pagar de nuevo una deuda ya pagada", async () => {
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
      transactionId: INTENTO, orderRef: "S00012", status: "paid", paidAt: "2026-12-30T14:15:00.000Z", amountBob: 1183.2,
    });
  });

  it("acepta la fecha de pago sin hora y tolera su ausencia", async () => {
    falso.pagar(INTENTO, "2026-12-30");
    expect((await cliente().getStatus(INTENTO)).paidAt).toBe("2026-12-30T04:00:00.000Z");
    falso.deudas.get(INTENTO)!.fecha_pago = null;
    expect(await cliente().getStatus(INTENTO)).toMatchObject({ status: "paid", paidAt: undefined });
  });

  it("no da por pagado un cobro en otra moneda", async () => {
    falso.pagar(INTENTO);
    falso.deudas.get(INTENTO)!.moneda = "USD";
    await expect(cliente().getStatus(INTENTO)).rejects.toMatchObject({ codigo: "MONEDA_DISTINTA" });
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
    ["respuesta que no es JSON", () => new Response("<html>"), "SIN_RESPUESTA"],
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
    const colgado: typeof fetch = (_u, init) =>
      new Promise((_r, rechazar) => init!.signal!.addEventListener("abort", () => rechazar(init!.signal!.reason)));
    await expect(cliente({ fetch: colgado, timeoutMs: 20 }).getStatus(INTENTO)).rejects.toMatchObject({ codigo: "SIN_RESPUESTA" });
  });
});

describe("aviso", () => {
  const firma = rutaAviso(INTENTO, SECRETO).split("/").at(-2)!;
  it("acepta solo la firma de ese intento con ese secreto", () => {
    expect(avisoValido(INTENTO, firma, SECRETO)).toBe(true);
    expect(avisoValido("S00013.118320.20261230", firma, SECRETO)).toBe(false);
    expect(avisoValido(INTENTO, firma, `${SECRETO}x`)).toBe(false);
    expect(avisoValido(INTENTO, "", SECRETO)).toBe(false);
    expect(avisoValido(INTENTO, "é".repeat(64), SECRETO)).toBe(false);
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
});
