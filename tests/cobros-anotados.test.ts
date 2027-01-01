import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consultarEstado, emitirQr, iniciarTarjeta, MAX_QR_POR_PEDIDO, procesarEvento, type Dependencias } from "@/lib/checkout/servicio";
import { construirConfig } from "@/lib/config";
import { OdooClient, OdooError } from "@/lib/odoo/client";
import { leerCobros } from "@/lib/odoo/notas";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { LibelulaClient } from "@/lib/payments/libelula";
import { ManejoQrProvider } from "@/lib/payments/manejoqr";
import { LibelulaFalso } from "./libelula-falso";
import { ManejoQrFalso, SECRETO_AVISO_FALSO, TOKEN_FALSO, URL_FALSA } from "./manejoqr-falso";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Lo que el sitio decide según las notas del pedido: tope de QR, monto registrado y pagos por revisar. */

const CLAVE = "clave-api-de-prueba-0123456789";
const REF = "S00012";
const AHORA = new Date("2026-12-30T15:00:00Z");
const lineas: string[] = [];
const registros = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const alertas = () => registros().filter((r) => "alerta" in r);
const sinNota = () => registros().filter((r) => r.message === "Pago confirmado sin una nota con el monto del cobro");

beforeEach(() => {
  vi.useFakeTimers({ now: AHORA, toFake: ["Date"] });
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
});
afterEach(() => {
  lineas.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function preparar({ conTarjeta = true } = {}) {
  const bd = bdEjemplo();
  bd["sale.order"] = [{
    id: 12, name: REF, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"],
    reference: false, partner_id: [50, "Ana"], date_order: "2026-12-30 10:00:00",
  }];
  bd["mail.message"] = [];
  const fallas = new Set<string>();
  const odoo = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE,
    EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.96",
  });
  const mqs = new ManejoQrFalso();
  const libelula = new LibelulaFalso("llave-ficticia");
  /** Dependencias nuevas sobre los mismos datos: otra instancia, o la misma después de reiniciarse. */
  const instancia = (): Dependencias => {
    const commerce = new OdooCommerceProvider(
      c, new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE, protocol: "json2", fetchImpl: odoo.fetchImpl }), undefined, async () => {},
    );
    const payments = new ManejoQrProvider({ baseUrl: URL_FALSA, token: TOKEN_FALSO, secretoAviso: SECRETO_AVISO_FALSO, maxEmisionesPorHora: 10_000, fetch: mqs.fetch });
    const tarjeta = new LibelulaClient({ appkey: "llave-ficticia", secretoAviso: "secreto-ficticio-de-pruebas-0123456789", ambiente: "staging", fetch: libelula.fetch });
    return {
      commerce, payments, proveedorPago: (id) => [payments, tarjeta].find((p) => p.id === id) ?? null,
      tarjeta: conTarjeta ? { proveedor: tarjeta, siteUrl: "https://staging.walisuma.test" } : null,
      catalogo: () => commerce.loadCatalog(), envios: [], minutosQr: 30,
    };
  };
  const d = instancia();
  const so = bd["sale.order"][0];
  const leer = async (x = d) => (await x.commerce.getOrder(REF))!;
  const pedirQr = async (x = d) => (await emitirQr(x, await leer(x))).transactionId;
  const vigente = () => String(so.reference).split(":").slice(1).join(":");
  const vencer = () => void (mqs.cobros.get(vigente())!.estado = "VENCIDO");
  const notas = () => bd["mail.message"].map((m) => String(m.body));
  const nota = (body: string) => void bd["mail.message"].push({ id: 9000 + bd["mail.message"].length, model: "sale.order", res_id: 12, body });
  return {
    d, so, bd, odoo, mqs, libelula, fallas, instancia, leer, pedirQr, vigente, vencer, notas, nota,
    /** Agota los QR del pedido y deja vencido el último. */
    agotar: async () => {
      for (let i = 0; i < MAX_QR_POR_PEDIDO; i++) {
        if (i) vencer();
        await pedirQr();
      }
      vencer();
    },
    conTarjetaPagada: async () => {
      await iniciarTarjeta(d, await leer());
      libelula.pagar(vigente());
      vi.setSystemTime(Date.now() + 6_000); // el cliente de Libélula reutiliza unos segundos el último estado
      return vigente();
    },
    revisar: () => notas().filter((n) => n.startsWith("REVISAR")),
  };
}

const HTML = (t: string) => `<div class="o_note">\n <p>${t}</p></div>`;

describe("lectura de las notas", () => {
  const qr = "QR emitido (manejoqr) por Bs 1183.20 — tipo de cambio 6.96 (vigente al 2026-12-30) — transacción cons-1";
  const tarjeta = "Cobro con tarjeta emitido (libelula) por Bs 69.60 — tipo de cambio 6.96 — transacción s.S00012.6960.20261230";
  const revisar = "REVISAR: el monto pagado no es el solicitado. Bs 1.00 por tarjeta (libelula) — transacción X [revisar:libelula:X:pago-abc]";

  it.each([["texto plano", (t: string) => t], ["dentro de etiquetas", HTML]])("en %s", (_, formato) => {
    expect(leerCobros([false, ...[qr, "Datos de esta compra", tarjeta, revisar].map(formato)])).toEqual({
      emitidos: [
        { medio: "qr", proveedor: "manejoqr", tx: "cons-1", amountBob: 1183.2 },
        { medio: "card", proveedor: "libelula", tx: "s.S00012.6960.20261230", amountBob: 69.6 },
      ],
      porRevisar: ["libelula:X:pago-abc"],
    });
  });

  it("una nota que no se entiende cuenta como cobro, sin inventar sus datos", () => {
    expect(leerCobros(["QR emitido y editado a mano", "Hablé con el cliente: QR emitido ayer"])).toEqual({ emitidos: [{ medio: "qr" }], porRevisar: [] });
  });

  it("un texto hostil no congela la lectura", () => {
    const antes = performance.now();
    for (const t of ["[revisar:", "QR emitido (", "[revisar:x", "<", "transacción "]) leerCobros([t.repeat(40_000), `QR emitido (a) por Bs 1.00 ${t.repeat(40_000)}`]);
    expect(performance.now() - antes).toBeLessThan(2_000);
  });
});

describe("tope de QR por pedido", () => {
  it("sin cupo, el último QR se conserva si todavía se puede pagar, y su pago confirma", async () => {
    const t = preparar();
    await t.agotar();
    const cobro = t.mqs.cobros.get(t.vigente())!;
    Object.assign(cobro, { estado: "QR_ACTIVO", venceEn: new Date(Date.now() + 60_000).toISOString() });
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/sigue vigente/) });
    expect(cobro.estado).toBe("QR_ACTIVO");
    t.mqs.pagar(cobro.id);
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
  });

  it("cuenta el QR vigente aunque su nota no se haya guardado", async () => {
    const t = preparar();
    await t.agotar();
    t.bd["mail.message"].pop();
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 429 });
  });

  it("emite cinco, contando el primero, y el sexto no: ni llama al proveedor para crearlo", async () => {
    const t = preparar({ conTarjeta: false });
    await t.agotar();
    expect(t.mqs.cobros.size).toBe(5);
    t.mqs.pedidos.length = 0;
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/Si no, contáctenos/) });
    expect(t.mqs.pedidos.some((p) => p.metodo === "POST" && p.ruta.endsWith("/cobros"))).toBe(false);
  });

  it("entregar de nuevo el vigente no suma", async () => {
    const t = preparar();
    const tx = await t.pedirQr();
    for (let i = 0; i < 10; i++) expect(await t.pedirQr()).toBe(tx);
    t.vencer();
    expect(await t.pedirQr()).not.toBe(tx);
  });

  it("vale para otra instancia y después de un reinicio", async () => {
    const t = preparar();
    await t.agotar();
    await expect(t.pedirQr(t.instancia())).rejects.toMatchObject({ status: 429 });
  });

  it("pasar por la tarjeta y volver gasta un QR cada vez; agotados, queda la tarjeta", async () => {
    const t = preparar();
    for (let i = 0; i < MAX_QR_POR_PEDIDO; i++) {
      await t.pedirQr();
      await iniciarTarjeta(t.d, await t.leer());
    }
    // Una sola llamada por QR: cada una gasta el cupo por hora, que es de todos los compradores.
    expect(t.mqs.pedidos.filter((p) => p.metodo === "POST" && p.ruta.endsWith("/cobros"))).toHaveLength(MAX_QR_POR_PEDIDO);
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/pague con tarjeta/) });
    expect((await iniciarTarjeta(t.d, await t.leer())).url).toMatch(/^https:/);
  });

  it("agotados, un pago tardío se descubre igual", async () => {
    const t = preparar();
    await t.agotar();
    t.mqs.pagosTardios.add(t.vigente());
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/revisión/) });
    expect(t.revisar()).toHaveLength(1);
  });

  it("si Odoo no deja contar, no emite", async () => {
    const t = preparar();
    await t.pedirQr();
    t.vencer();
    t.fallas.add("mail.message.search_read");
    await expect(t.pedirQr()).rejects.toBeInstanceOf(OdooError);
    expect(t.mqs.cobros.size).toBe(1);
  });

  it("el mismo QR anotado dos veces cuenta una", async () => {
    const t = preparar();
    const tx = await t.pedirQr();
    for (let i = 0; i < 6; i++) t.nota(`QR emitido (manejoqr) por Bs 69.60 — tipo de cambio 6.96 — transacción ${tx}`);
    t.vencer();
    expect(await t.pedirQr()).not.toBe(tx);
  });
});

describe("monto registrado al emitir", () => {
  const casos = [
    ["QR", async (t: ReturnType<typeof preparar>) => { const tx = await t.pedirQr(); t.mqs.pagar(tx); return tx; }],
    ["tarjeta", (t: ReturnType<typeof preparar>) => t.conTarjetaPagada()],
  ] as const;
  const editar = (t: ReturnType<typeof preparar>, f: (n: string) => string) => t.bd["mail.message"].forEach((m) => (m.body = f(String(m.body))));

  describe.each(casos)("con %s", (_, pagar) => {
    it("si coincide, confirma sin avisos", async () => {
      const t = preparar();
      await pagar(t);
      expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
      expect([...sinNota(), ...alertas()]).toEqual([]);
    });

    it("si no coincide, no confirma: una nota y una alerta, aunque se consulte varias veces", async () => {
      const t = preparar();
      const tx = await pagar(t);
      editar(t, (n) => n.replace("Bs 69.60", "Bs 69.61"));
      for (let i = 0; i < 3; i++) expect(await consultarEstado(t.instancia(), REF)).toMatchObject({ enRevision: true, orden: { status: "pending_payment" } });
      expect(t.revisar()).toEqual([expect.stringContaining("Bs 69.60 (solicitado: Bs 69.61)")]);
      expect(alertas()).toMatchObject([{ alerta: "pago_revisar", motivo: "monto_distinto", ref: REF, tx }]);
    });

    it.each([
      ["falta", () => ""],
      ["no se entiende", (n: string) => n.replace("por Bs 69.60", "por un monto")],
      ["es de otro cobro", (n: string) => n.replace(/Bs 69\.60(.*transacción ).*$/, "Bs 1.00$1OTRO")],
    ])("si la nota %s, confirma y deja registro", async (_, cambio) => {
      const t = preparar();
      const tx = await pagar(t);
      editar(t, cambio);
      expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
      expect(sinNota()).toMatchObject([{ severity: "WARNING", ref: REF, tx }]);
      expect(alertas()).toEqual([]);
    });

    it("si Odoo no deja leer las notas, lanza para que se reintente y no confirma", async () => {
      const t = preparar();
      await pagar(t);
      t.fallas.add("mail.message.search_read");
      await expect(consultarEstado(t.d, REF)).rejects.toBeInstanceOf(OdooError);
      expect(t.so.state).toBe("draft");
    });
  });
});

describe("pagos por revisar del mismo cobro", () => {
  const marcar = (t: ReturnType<typeof preparar>, marca: string) => t.nota(`REVISAR: el monto pagado no es el solicitado. Bs 69.60 por tarjeta [revisar:${marca}]`);

  it.each([["la del cobro", ""], ["la propia de un pago", ":pago-0123456789ab"]])("tarjeta con la marca %s: ni la página ni el aviso confirman", async (_, fin) => {
    const t = preparar();
    const tx = await t.conTarjetaPagada();
    marcar(t, `libelula:${tx}${fin}`);
    const anteriores = t.revisar().length;
    expect(await consultarEstado(t.instancia(), REF)).toMatchObject({ enRevision: true });
    const d = t.instancia();
    expect(await procesarEvento(d, { transactionId: tx, orderRef: REF, status: "paid" }, d.tarjeta!.proveedor)).toBeNull();
    expect(t.so.state).toBe("draft");
    // Con solo la marca de otro pago, este queda anotado una vez; si no, no se perdería su rastro.
    expect(t.revisar().length - anteriores).toBe(fin ? 1 : 0);
    expect(alertas()).toHaveLength(fin ? 1 : 0);
  });

  it("la marca de otro cobro o de otro intento parecido no impide confirmar", async () => {
    const t = preparar();
    const tx = await t.conTarjetaPagada();
    for (const marca of ["libelula:OTRO", `libelula:${tx}1`, `libelula:${tx}:otra`, `mock:${tx}`]) marcar(t, marca);
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
  });

  it("QR en revisión que una persona acepta en ManejoQRSimple: sí confirma", async () => {
    const t = preparar();
    const tx = await t.pedirQr();
    t.mqs.cobros.get(tx)!.estado = "EN_REVISION";
    expect(await consultarEstado(t.d, REF)).toMatchObject({ enRevision: true });
    expect(t.revisar()).toHaveLength(1);
    t.mqs.pagar(tx);
    expect((await consultarEstado(t.d, REF)).orden.status).toBe("paid");
  });
});

describe("el pedido cambia mientras se emite el QR", () => {
  /** Ejecuta `cambio` justo después de que el proveedor crea el QR. */
  const alCrear = (t: ReturnType<typeof preparar>, cambio: () => unknown) => {
    const crear = t.d.payments.createQr.bind(t.d.payments);
    t.d.payments.createQr = async (s) => {
      const qr = await crear(s);
      await cambio();
      return qr;
    };
  };

  it.each<[string, (t: ReturnType<typeof preparar>) => void, RegExp]>([
    ["se paga", (t) => (t.so.state = "sale"), /ya no admite pagos/],
    ["se anula", (t) => (t.so.state = "cancel"), /ya no admite pagos/],
    ["pasa a otro cobro", (t) => (t.so.reference = "libelula:OTRO"), /otra ventana/],
  ])("%s: no entrega el QR nuevo, lo anula y no toca la orden", async (_, cambio, mensaje) => {
    const t = preparar();
    alCrear(t, () => cambio(t));
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(mensaje) });
    expect([...t.mqs.cobros.values()].map((c) => c.estado)).toEqual(["ANULADO"]);
    expect(t.notas()).toEqual([]);
  });

  it("dos solicitudes a la vez reciben el mismo QR, y sigue vigente", async () => {
    const t = preparar();
    const orden = await t.leer();
    const [a, b] = await Promise.all([emitirQr(t.d, orden), emitirQr(t.instancia(), orden)]);
    expect(a.transactionId).toBe(b.transactionId);
    expect(t.mqs.cobros.get(a.transactionId)!.estado).toBe("QR_ACTIVO");
    expect(t.vigente()).toBe(a.transactionId);
  });

  it("si otra solicitud ya guardó este mismo QR, lo entrega sin anotarlo de nuevo ni anularlo", async () => {
    const t = preparar();
    const orden = await t.leer();
    alCrear(t, () => emitirQr(t.instancia(), orden));
    const { transactionId } = await emitirQr(t.d, orden);
    expect(t.vigente()).toBe(transactionId);
    expect(t.mqs.cobros.get(transactionId)!.estado).toBe("QR_ACTIVO");
    expect(t.notas()).toHaveLength(1);
  });

  it("si no puede anular el QR que no entrega, avisa", async () => {
    const t = preparar();
    alCrear(t, () => {
      t.so.state = "cancel";
      t.mqs.anulacionFalla.set([...t.mqs.cobros.keys()][0], { status: 503, codigo: "SERVICIO_NO_DISPONIBLE" });
    });
    await expect(t.pedirQr()).rejects.toMatchObject({ status: 409 });
    expect(alertas()).toMatchObject([{ alerta: "cobro_por_verificar", motivo: "anulacion_sin_comprobar", ref: REF, tx: [...t.mqs.cobros.keys()][0] }]);
  });

  it("si Odoo no responde al releer, conserva el QR y el reintento entrega el mismo", async () => {
    const t = preparar();
    alCrear(t, () => t.fallas.add("sale.order.search_read"));
    await expect(t.pedirQr()).rejects.toBeInstanceOf(OdooError);
    t.fallas.clear();
    expect(await t.pedirQr(t.instancia())).toBe([...t.mqs.cobros.keys()][0]);
    expect(t.mqs.cobros.size).toBe(1);
  });
});
