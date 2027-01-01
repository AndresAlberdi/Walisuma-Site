import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitirQr, iniciarTarjeta, type Dependencias } from "@/lib/checkout/servicio";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { construirConfig } from "@/lib/config";
import { OdooClient } from "@/lib/odoo/client";
import { OdooCommerceProvider } from "@/lib/odoo/provider";
import { idIntento, LibelulaClient } from "@/lib/payments/libelula";
import { MockQrProvider } from "@/lib/payments/mock";
import { conciliarTarjeta } from "@/lib/tareas/conciliacion";
import { ejecutarTareaDiaria } from "@/lib/tareas/diaria";
import { LibelulaFalso } from "./libelula-falso";
import { bdEjemplo, crearOdooFalso } from "./odoo-falso";

/** Conciliación diaria contra Libélula, Odoo y el vigilante simulados. */

const APPKEY = "llave-de-prueba-ficticia";
const CLAVE_ODOO = "clave-api-de-prueba-0123456789";
const VIGILANTE = "https://vigilante.test/ping/secreto";
const REF = "S00012";
const INTENTO = `s.${REF}.6960.20261230`;
const AHORA = new Date("2026-12-30T15:00:00Z");

const lineas: string[] = [];
const registros = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const alertas = () => registros().filter((r) => "alerta" in r).map(({ alerta, ref, tx, motivo }) => ({ alerta, ref, tx, motivo }));
const pings: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: AHORA, toFake: ["Date"] });
  for (const m of ["log", "warn"] as const) vi.spyOn(console, m).mockImplementation((l) => void lineas.push(String(l)));
  vi.stubGlobal("fetch", async (u: string) => {
    pings.push(new URL(u).pathname);
    return new Response("OK");
  });
});
afterEach(() => {
  try {
    // Ni la llave ni los datos del comprador que trae la lista de pagos.
    for (const dato of [APPKEY, "cliente@ejemplo.bo", "Luis", "Suarez", "469970499"]) expect(lineas.join("\n")).not.toContain(dato);
  } finally {
    lineas.length = 0;
    pings.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

function preparar(ambiente: "staging" | "production" = "staging") {
  const bd = bdEjemplo();
  const orden = (id: number, extra: Record<string, unknown> = {}) => {
    const o = { id, name: `S${String(id).padStart(5, "0")}`, state: "draft", origin: "walisuma.bo", amount_total: 10, currency_id: [2, "USD"], reference: false, partner_id: [50, "Ana"], date_order: "2026-12-30 10:00:00", ...extra };
    bd["sale.order"].push(o);
    return o as typeof o & { reference: string | false };
  };
  const so = orden(12);
  const fallas = new Set<string>();
  const odoo = crearOdooFalso(bd, { fallar: (modelo, metodo) => fallas.has(`${modelo}.${metodo}`) });
  const c = construirConfig({
    COMMERCE_PROVIDER: "odoo", ODOO_URL: "https://erp.walisuma.test", ODOO_DB: "walisuma", ODOO_API_KEY: CLAVE_ODOO,
    EXCHANGE_RATE_SOURCE: "fixed", EXCHANGE_RATE_USD_BOB: "6.96",
  });
  /** Otra instancia del sitio: sin nada en memoria. */
  const comercio = () =>
    new OdooCommerceProvider(c, new OdooClient({ url: c.ODOO_URL!, db: "walisuma", apiKey: CLAVE_ODOO, protocol: "json2", fetchImpl: odoo.fetchImpl }), undefined, async () => {});
  const falso = new LibelulaFalso(APPKEY);
  const payments = new MockQrProvider("s".repeat(40));
  const nuevas = (): Dependencias & { tarjeta: { proveedor: LibelulaClient; siteUrl: string } } => {
    const proveedor = new LibelulaClient({ appkey: APPKEY, secretoAviso: "s".repeat(40), ambiente, fetch: falso.fetch });
    return {
      commerce: comercio(), payments, tarjeta: { proveedor, siteUrl: "https://staging.walisuma.test" },
      proveedorPago: (id) => [payments, proveedor].find((p) => p.id === id) ?? null,
      catalogo: () => Promise.reject(new Error("no se usa")), envios: [], minutosQr: 30,
    };
  };
  const d = nuevas();
  const limpiar = vi.fn(async () => {});
  /** Cada corrida ocurre en una instancia nueva, salvo que se indique otra. */
  const correr = (e = nuevas()) => ejecutarTareaDiaria(e.commerce, VIGILANTE, limpiar, (restante) => conciliarTarjeta(e, e.tarjeta.proveedor, restante));
  return {
    bd, so, orden, fallas, odoo, falso, d, nuevas, correr, limpiar,
    iniciar: async () => iniciarTarjeta(d, (await d.commerce.getOrder(REF))!),
    pagada: async () => {
      await iniciarTarjeta(d, (await d.commerce.getOrder(REF))!);
      falso.pagar(INTENTO);
    },
    revisar: () => (bd["mail.message"] ?? []).map((m) => String(m.body)).filter((n) => n.startsWith("REVISAR")),
    resumen: () => registros().findLast((r) => String(r.message).includes("onciliación de tarjeta"))!,
  };
}

describe("qué hace con cada pago", () => {
  it("confirma la orden cuyo aviso nunca llegó, una sola vez", async () => {
    const t = preparar();
    await t.pagada();
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("sale");
    expect(t.resumen()).toMatchObject({ severity: "INFO", pagos: 1, confirmados: 1 });
    const notas = t.bd["mail.message"].length;
    const llamadas = t.falso.llamadas.length;
    expect(await t.correr()).toBe(true);
    expect(t.bd["mail.message"]).toHaveLength(notas);
    // El segundo día basta la lista: el pago ya está anotado en su orden.
    expect(t.falso.llamadas).toHaveLength(llamadas + 1);
    expect(t.resumen()).toMatchObject({ pagos: 1, anotados: 1, confirmados: 0 });
    expect(alertas()).toEqual([]);
    expect(pings).toEqual(["/ping/secreto", "/ping/secreto"]);
    expect(t.limpiar).toHaveBeenCalledTimes(2);
  });

  const sobrantes: [string, string, (t: ReturnType<typeof preparar>) => Promise<unknown> | void][] = [
    ["la orden pasó a QR", "no_vigente", async (t) => emitirQr(t.d, (await t.d.commerce.getOrder(REF))!)],
    ["la orden pasó a QR y se confirmó", "no_vigente", async (t) => {
      await emitirQr(t.d, (await t.d.commerce.getOrder(REF))!);
      t.so.state = "sale";
    }],
    ["la orden se anuló", "orden_anulada", (t) => void (t.so.state = "cancel")],
    ["la orden perdió su referencia", "no_vigente", (t) => void (t.so.reference = false)],
    ["una persona confirmó la orden", "orden_ya_confirmada", (t) => void (t.so.state = "sale")],
  ];
  it.each(sobrantes)("si %s, anota el pago y alerta una vez", async (_, motivo, cambiar) => {
    const t = preparar();
    await t.iniciar();
    await cambiar(t);
    t.falso.pagar(INTENTO);
    expect(await t.correr()).toBe(true);
    expect(await t.correr()).toBe(true);
    expect(t.revisar()).toHaveLength(1);
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo }]);
    expect(pings[0]).toBe("/ping/secreto/fail");
    expect(t.limpiar).toHaveBeenCalledTimes(2);
  });

  it("si la orden se anula después de confirmada, avisa el dinero que hay que devolver", async () => {
    const t = preparar();
    await t.pagada();
    await t.correr();
    t.so.state = "cancel";
    await t.correr();
    await t.correr();
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo: "orden_anulada" }]);
  });

  it.each([
    ["otro monto", (p: Record<string, unknown>[]) => p.map((x) => ({ ...x, monto_pagado: 1 }))],
    ["otra moneda", (p: Record<string, unknown>[]) => p.map((x) => ({ ...x, moneda: "USD" }))],
  ])("con %s no confirma: anota y alerta una vez", async (_, alListar) => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = alListar;
    expect(await t.correr()).toBe(true);
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("draft");
    expect(t.revisar()).toHaveLength(1);
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo: "monto_distinto" }]);
  });

  it("anota un segundo pago aunque el primero ya haya confirmado la orden", async () => {
    const t = preparar();
    await t.pagada();
    await t.correr();
    t.falso.alListar = (p) => [...p, { ...p[0], id_transaccion: "lib-2" }];
    await t.correr();
    await t.correr();
    expect(t.revisar()).toEqual([expect.stringMatching(/orden ya confirmada.*Bs 69\.60 por tarjeta.*:pago-[0-9a-f]{12}\]$/)]);
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo: "orden_ya_confirmada" }]);
  });

  /** Lo que una persona devolvería si suma las notas. */
  const sumaNotas = (t: ReturnType<typeof preparar>) => t.revisar().reduce((s, n) => s + Number(/\. Bs ([\d.]+) /.exec(n)![1]), 0);

  it.each([
    ["otra fecha", { fecha_pago: "2026-12-30 11:00:00" }, 139.2],
    ["otro monto", { monto_pagado: 50 }, 119.6],
  ])("un segundo pago con el mismo número de Libélula y %s no se pierde", async (_, cambio, total) => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => [...p, { ...p[0], ...cambio }];
    await t.correr();
    await t.correr();
    expect(t.revisar()).toHaveLength(2);
    expect(sumaNotas(t)).toBeCloseTo(total);
    expect(t.so.state).toBe("draft");
    expect(alertas()).toHaveLength(1);
  });

  it.each([
    ["el primero", 1],
    ["el segundo", 0],
  ])("con dos pagos anotados, el pedido no se confirma cuando %s sale de la ventana", async (_, queda) => {
    const t = preparar();
    await t.pagada();
    const dos = (p: Record<string, unknown>[]) => [p[0], { ...p[0], id_transaccion: "lib-2", fecha_pago: "2026-12-31 09:00:00" }];
    t.falso.alListar = dos;
    await t.correr();
    t.falso.alListar = (p) => [dos(p)[queda]];
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("draft");
    expect(t.revisar()).toHaveLength(2);
    expect(alertas()).toHaveLength(1);
  });

  it("dos abonos que suman lo solicitado los revisa una persona, y no se repiten al quedar uno", async () => {
    const t = preparar();
    await t.pagada();
    const partes = (p: Record<string, unknown>[]) => [{ ...p[0], monto_pagado: 30 }, { ...p[0], monto_pagado: 39.6 }];
    t.falso.alListar = partes;
    await t.correr();
    t.falso.alListar = (p) => partes(p).slice(1);
    await t.correr();
    expect(t.so.state).toBe("draft");
    expect(sumaNotas(t)).toBeCloseTo(69.6);
    expect(alertas()).toHaveLength(1);
  });

  it("un abono por otro monto se anota aunque el cobro ya tenga una nota por lo solicitado", async () => {
    const t = preparar();
    await t.pagada();
    t.so.state = "cancel";
    await t.correr();
    t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: 1 }));
    await t.correr();
    await t.correr();
    expect(t.revisar()).toEqual([expect.stringContaining("Bs 69.60 por"), expect.stringContaining("Bs 1.00 (solicitado: Bs 69.60)")]);
    expect(alertas().map((a) => a.motivo)).toEqual(["orden_anulada", "monto_distinto"]);
  });

  it("si la orden confirmada con un pago doble se anula, también hay que devolver el primero", async () => {
    const t = preparar();
    await t.pagada();
    await t.correr();
    t.falso.alListar = (p) => [...p, { ...p[0], id_transaccion: "lib-2" }];
    await t.correr();
    t.so.state = "cancel";
    await t.correr();
    await t.correr();
    expect(t.revisar()).toHaveLength(2);
    expect(sumaNotas(t)).toBeCloseTo(139.2);
    expect(alertas().map((a) => a.motivo)).toEqual(["orden_ya_confirmada", "orden_anulada"]);
  });

  it("si solo se guarda la primera de dos notas, falla, y el reintento escribe la que falta", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => [...p, { ...p[0], id_transaccion: "lib-2" }];
    const e = t.nuevas();
    const guardar = e.commerce.recordUnmatchedPayment.bind(e.commerce);
    let veces = 0;
    e.commerce.recordUnmatchedPayment = async (...a) => {
      if (++veces === 2) throw new Error("caído");
      return guardar(...a);
    };
    expect(await t.correr(e)).toBe(false);
    expect(t.revisar()).toHaveLength(1);
    expect(await t.correr()).toBe(true);
    expect(t.revisar()).toHaveLength(2);
    expect(sumaNotas(t)).toBeCloseTo(139.2);
  });

  it.each([69.6, 50])("dos filas iguales de Bs %d sin número de Libélula son dos pagos", async (monto_pagado) => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => [p[0], p[0]].map((x) => ({ ...x, id_transaccion: null, monto_pagado }));
    await t.correr();
    await t.correr();
    expect(t.revisar()).toHaveLength(2);
    expect(sumaNotas(t)).toBeCloseTo(monto_pagado * 2);
  });

  it("anota el segundo pago con su fecha aunque la lista lo traiga primero, y no lo repite si la orden se anula", async () => {
    const t = preparar();
    await t.pagada();
    await t.correr();
    const segundo = (p: Record<string, unknown>[]) => ({ ...p[0], id_transaccion: "lib-2", fecha_pago: "2026-12-31 09:00:00" });
    t.falso.alListar = (p) => [segundo(p), p[0]];
    await t.correr();
    expect(t.revisar()).toEqual([expect.stringContaining("2026-12-31T13:00:00.000Z")]);
    t.so.state = "cancel";
    // El primero ya salió de la ventana.
    t.falso.alListar = (p) => [segundo(p)];
    await t.correr();
    expect(t.revisar()).toHaveLength(1);
  });

  it("un abono por otro monto y después uno exacto no confirman la orden", async () => {
    const t = preparar();
    await t.pagada();
    const parcial = (p: Record<string, unknown>[]) => ({ ...p[0], monto_pagado: 50 });
    t.falso.alListar = (p) => [parcial(p)];
    await t.correr();
    t.falso.alListar = (p) => [parcial(p), { ...p[0], id_transaccion: "lib-2" }];
    await t.correr();
    expect(t.so.state).toBe("draft");
    expect(sumaNotas(t)).toBeCloseTo(119.6);
    expect(alertas()).toHaveLength(2);
  });

  it("el mismo pago no se repite si la lista empieza a informar la moneda", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: 50 }));
    await t.correr();
    t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: 50, moneda: "BOB" }));
    await t.correr();
    expect(t.revisar()).toHaveLength(1);
  });

  it.each([
    ["anularla", "cancel", "orden_anulada"],
    ["confirmarla", "sale", "orden_ya_confirmada"],
  ])("si la lista y la consulta no coinciden, %s en Odoo destraba la tarea", async (_, state, motivo) => {
    const t = preparar();
    await t.iniciar();
    t.falso.pagosExtra.push({ identificador: INTENTO, id_transaccion: "lib-1", monto_pagado: 69.6 });
    expect(await t.correr()).toBe(false);
    expect(t.revisar()).toEqual([]);
    t.so.state = state;
    expect(await t.correr()).toBe(true);
    expect(await t.correr()).toBe(true);
    expect(t.revisar()).toHaveLength(1);
    expect(alertas().map((a) => a.motivo)).toEqual(["sin_registrar", motivo]);
  });

  it("los pagos ya anotados no cuestan una lectura cada uno", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: 1 }));
    await t.correr();
    const antes = t.odoo.llamadas.length;
    await t.correr();
    // La del control y las dos de `pagosAnotados`.
    expect(t.odoo.llamadas.length - antes).toBe(3);
  });

  it("si otra corrida anotó el pago entretanto, no cuenta como nuevo", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: 1 }));
    const e = t.nuevas();
    e.commerce.recordUnmatchedPayment = async () => false;
    expect(await t.correr(e)).toBe(true);
    expect(t.resumen()).toMatchObject({ por_revisar: 0, anotados: 1 });
    expect(alertas()).toEqual([]);
  });

  it("dos órdenes con el mismo número de Libélula se confirman las dos", async () => {
    const t = preparar();
    await t.pagada();
    const otro = idIntento("staging", "S00013", 69.6, "2026-12-30");
    const so = t.orden(13, { reference: `libelula:${otro}` });
    t.falso.deudas.set(otro, { ...t.falso.deudas.get(INTENTO)!, identificador: otro });
    t.falso.alListar = (p) => p.map((x) => ({ ...x, id_transaccion: 7 }));
    expect(await t.correr()).toBe(true);
    expect([t.so.state, so.state]).toEqual(["sale", "sale"]);
  });

  it("un segundo pago de un cobro ya por revisar deja otra nota y otra alerta, una vez", async () => {
    const t = preparar();
    await t.pagada();
    t.so.state = "cancel";
    await t.correr();
    t.falso.alListar = (p) => [...p, { ...p[0], id_transaccion: "lib-2" }];
    await t.correr();
    await t.correr();
    expect(t.revisar()).toEqual([expect.stringContaining("Bs 69.60 por"), expect.stringMatching(/está anulada.*Bs 69\.60 por/)]);
    expect(alertas().map((a) => a.motivo)).toEqual(["orden_anulada", "orden_anulada"]);
  });

  it("si el aviso confirma la orden durante la corrida, no hay nada que revisar", async () => {
    const t = preparar();
    await t.pagada();
    const e = t.nuevas();
    const leer = e.commerce.pagosAnotados.bind(e.commerce);
    let primera = true;
    e.commerce.pagosAnotados = async (...a) => {
      const r = await leer(...a);
      if (primera) await t.d.commerce.markPaid(REF, { provider: "libelula", medio: "card", transactionId: INTENTO, amountBob: 69.6, paidAt: "2026-12-30T14:00:00Z" });
      primera = false;
      return r;
    };
    expect(await t.correr(e)).toBe(true);
    expect(pings).toEqual(["/ping/secreto"]);
    expect(t.revisar()).toEqual([]);
  });

  it("no confirma si la lista omite la moneda y la deuda está en otra", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.deudas.get(INTENTO)!.moneda = "USD";
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("draft");
    expect(alertas().map((a) => a.motivo)).toEqual(["monto_distinto"]);
  });

  it("consulta el cobro de nuevo aunque un estado «pendiente» esté reciente en memoria", async () => {
    const t = preparar();
    await t.iniciar();
    const e = t.nuevas();
    expect((await e.tarjeta.proveedor.getStatus(INTENTO)).status).toBe("pending");
    t.falso.pagar(INTENTO);
    expect(await t.correr(e)).toBe(true);
    expect(t.so.state).toBe("sale");
  });

  it("la misma transacción repetida en la lista es un solo pago", async () => {
    const t = preparar();
    await t.pagada();
    t.falso.alListar = (p) => [...p, p[0]];
    await t.correr();
    expect(t.so.state).toBe("sale");
    expect(alertas()).toEqual([]);
  });

  it("ignora los pagos de otro ambiente de prueba, pero en producción los avisa", async () => {
    const ajeno = { identificador: `l.${REF}.6960.20261230`, id_transaccion: "lib-x", monto_pagado: 69.6 };
    const t = preparar();
    t.falso.pagosExtra.push(ajeno);
    await t.correr();
    expect(alertas()).toEqual([]);
    const p = preparar("production");
    p.falso.pagosExtra.push(ajeno);
    await p.correr();
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: undefined, tx: "lib-x", motivo: "orden_inexistente" }]);
  });
});

describe("pagos sin una orden", () => {
  const huerfano = idIntento("staging", "S00099", 69.6, "2026-12-30");
  const conHuerfanos = () => {
    const t = preparar();
    t.falso.pagosExtra.push(
      { identificador: huerfano, id_transaccion: "lib-1", monto_pagado: 69.6 },
      { identificador: "469970499", id_transaccion: "lib-2", monto_pagado: 35 },
    );
    return t;
  };
  const esperadas = expect.arrayContaining([
    { alerta: "pago_revisar", ref: "S00099", tx: huerfano, motivo: "orden_inexistente" },
    // El identificador ajeno puede ser un documento: se informa el número de Libélula.
    { alerta: "pago_revisar", ref: undefined, tx: "lib-2", motivo: "orden_inexistente" },
  ]);

  it("alertan y se cuentan, pero la tarea termina bien, sin reintento, y la limpieza corre", async () => {
    const t = conHuerfanos();
    expect(await t.correr()).toBe(true);
    expect(alertas()).toEqual(esperadas);
    expect(alertas()).toHaveLength(2);
    expect(registros()).toContainEqual({ severity: "WARNING", message: "Tarea diaria terminada", porRevisar: 0, conciliadosPorRevisar: 0, sinOrden: 2 });
    expect(pings).toEqual(["/ping/secreto/fail"]);
    expect(t.limpiar).toHaveBeenCalledTimes(1);
  });

  it("se avisan también si la tarea falla por otra causa", async () => {
    const t = conHuerfanos();
    await t.pagada();
    t.fallas.add("sale.order.action_confirm");
    expect(await t.correr()).toBe(false);
    expect(alertas()).toEqual(esperadas);
    // El pago que Odoo no dejó confirmar también se avisa.
    expect(alertas()).toHaveLength(3);
    expect(alertas()).toContainEqual({ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo: "sin_registrar" });
    expect(t.limpiar).not.toHaveBeenCalled();
  });

  it("los de identificador desconocido se avisan aunque Odoo no responda", async () => {
    const t = conHuerfanos();
    const leer = vi.spyOn(OdooCommerceProvider.prototype, "pagosAnotados").mockRejectedValue(new Error("caído"));
    expect(await t.correr()).toBe(false);
    expect(leer).toHaveBeenCalled();
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: undefined, tx: "lib-2", motivo: "orden_inexistente" }]);
  });
});

describe("ventana de 30 días", () => {
  const el = (fecha: string) => vi.setSystemTime(new Date(`${fecha}T10:30:00Z`)); // 06:30 en La Paz

  it("sigue buscando el pago que Odoo no deja aplicar, y lo confirma cuando se arregla", async () => {
    const t = preparar();
    await t.pagada();
    t.fallas.add("sale.order.action_confirm");
    el("2027-01-09");
    expect(await t.correr()).toBe(false);
    expect(alertas()).toEqual([{ alerta: "pago_revisar", ref: REF, tx: INTENTO, motivo: "sin_registrar" }]);
    t.fallas.clear();
    el("2027-01-29");
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("sale");
  });

  it("no pide pagos más antiguos", async () => {
    const t = preparar();
    await t.pagada();
    el("2027-01-30");
    expect(await t.correr()).toBe(true);
    expect(t.resumen()).toMatchObject({ pagos: 0 });
  });

  it("avisa un pago sin orden a diario solo tres días; después, los martes, igual que al vigilante", async () => {
    const t = preparar();
    t.falso.pagosExtra.push({ identificador: idIntento("staging", "S00099", 69.6, "2026-12-30"), id_transaccion: "lib-1", monto_pagado: 69.6, fecha_pago: "2026-12-30 10:00:00" });
    const resultado: [string, number, boolean][] = [];
    for (const dia of ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06"]) {
      el(dia);
      lineas.length = pings.length = 0;
      expect(await t.correr()).toBe(true);
      resultado.push([dia, alertas().filter((a) => a.motivo === "orden_inexistente").length, pings[0].endsWith("/fail")]);
    }
    expect(resultado).toEqual([
      ["2026-12-31", 1, true],
      ["2027-01-01", 1, true],
      ["2027-01-02", 1, true],
      ["2027-01-03", 0, false],
      ["2027-01-04", 0, false],
      ["2027-01-05", 1, true], // martes
      ["2027-01-06", 0, false],
    ]);
  });

  it("sin fecha, un pago sin orden se avisa siempre", async () => {
    const t = preparar();
    t.falso.pagosExtra.push({ identificador: "x", id_transaccion: "lib-1", monto_pagado: 1 });
    el("2027-01-20");
    await t.correr();
    expect(alertas()).toHaveLength(1);
    expect(pings).toEqual(["/ping/secreto/fail"]);
  });
});

describe("fallas pasajeras", () => {
  const fallas: [string, (t: ReturnType<typeof preparar>) => void][] = [
    ["Libélula responde 500", (t) => void (t.falso.proxima = () => new Response("no", { status: 500 }))],
    ["Libélula rechaza la consulta", (t) => void (t.falso.proxima = () => Response.json({ error: 1, mensaje: "Error de cliente@ejemplo.bo" }))],
    ["Libélula rechaza la consulta con una lista vacía", (t) => void (t.falso.proxima = () => Response.json({ error: 1, mensaje: "Documento 469970499 no válido", datos: [] }))],
    ["la lista viene sin datos", (t) => void (t.falso.proxima = () => Response.json({ error: 0, mensaje: "x", datos: null }))],
    ["un pago viene sin monto", (t) => void (t.falso.alListar = (p) => p.map((x) => ({ ...x, monto_pagado: undefined })))],
    ["la lista viene incompleta", (t) => void (t.falso.proxima = () => Response.json({ error: 0, mensaje: "24 pagos encontrados.", datos: [] }))],
    ["Odoo no confirma la orden", (t) => void t.fallas.add("sale.order.action_confirm")],
    ["la consulta del cobro contradice la lista", (t) => {
      t.falso.deudas.get(INTENTO)!.pagado = false;
      t.falso.pagosExtra.push({ identificador: INTENTO, id_transaccion: "lib-1", monto_pagado: 69.6 });
    }],
  ];
  it.each(fallas)("si %s, la tarea falla, la limpieza no corre y el reintento lo resuelve", async (_, romper) => {
    const t = preparar();
    await t.pagada();
    romper(t);
    expect(await t.correr()).toBe(false);
    expect(pings).toEqual(["/ping/secreto/fail"]);
    expect(t.limpiar).not.toHaveBeenCalled();
    expect(t.so.state).toBe("draft");
    Object.assign(t.falso, { proxima: null, alListar: (p: Record<string, unknown>[]) => p });
    t.falso.pagosExtra.length = 0;
    t.fallas.clear();
    t.falso.pagar(INTENTO);
    expect(await t.correr()).toBe(true);
    expect(t.so.state).toBe("sale");
  });

  it("si una nota no se guarda, la tarea falla y el reintento la escribe una vez", async () => {
    const t = preparar();
    await t.pagada();
    t.so.state = "cancel";
    t.fallas.add("sale.order.message_post");
    expect(await t.correr()).toBe(false);
    expect(new Set(alertas().map((a) => a.motivo))).toEqual(new Set(["sin_registrar"]));
    t.fallas.clear();
    expect(await t.correr()).toBe(true);
    expect(t.revisar()).toHaveLength(1);
  });

  it("si el control no pudo leer, no concilia", async () => {
    const t = preparar();
    await t.pagada();
    const antes = t.falso.llamadas.length;
    t.fallas.add("mail.message.search_read");
    expect(await t.correr()).toBe(false);
    expect(t.falso.llamadas).toHaveLength(antes);
  });

  it("un pago que falla no impide los demás", async () => {
    const t = preparar();
    await t.pagada();
    t.orden(13, { state: "cancel" });
    const otro = idIntento("staging", "S00013", 69.6, "2026-12-30");
    t.falso.deudas.set(otro, { ...t.falso.deudas.get(INTENTO)!, identificador: otro });
    t.fallas.add("sale.order.action_confirm");
    expect(await t.correr()).toBe(false);
    expect(t.revisar()).toEqual([expect.stringContaining(otro)]);
  });
});

describe("tiempo", () => {
  it("sin tiempo suficiente no empieza, y es una falla", async () => {
    const t = preparar();
    const e = t.nuevas();
    expect(await conciliarTarjeta(e, e.tarjeta.proveedor, () => 7_999)).toEqual({ bien: false, porRevisar: 0, sinOrden: [] });
    expect(t.falso.llamadas).toEqual([]);
  });

  it("lo que no alcanza a revisar cuenta como falla y lo dice", async () => {
    const t = preparar();
    await t.pagada();
    const e = t.nuevas();
    let quedan = 20_000;
    const leer = e.commerce.pagosAnotados.bind(e.commerce);
    e.commerce.pagosAnotados = async (...a) => {
      quedan = 7_000;
      return leer(...a);
    };
    expect((await conciliarTarjeta(e, e.tarjeta.proveedor, () => quedan)).bien).toBe(false);
    expect(t.so.state).toBe("draft");
    expect(t.resumen()).toMatchObject({ severity: "WARNING", pendientes: 1 });
  });

  it("se corta si algo no responde, y comparte los 30 s con el control", async () => {
    const t = preparar();
    const e = t.nuevas();
    e.commerce.pagosAnotados = () => new Promise(() => {});
    const inicio = performance.now();
    expect((await conciliarTarjeta(e, e.tarjeta.proveedor, () => 8_050 - (performance.now() - inicio))).bien).toBe(false);
    const recibido: number[] = [];
    await ejecutarTareaDiaria({ contarPagosPorRevisar: () => new Promise((r) => setTimeout(() => r(0), 300)) }, VIGILANTE, undefined, async (restante) => {
      recibido.push(restante());
      return { bien: true, porRevisar: 0, sinOrden: [] };
    });
    expect(recibido[0]).toBeLessThanOrEqual(29_750);
    expect(recibido[0]).toBeGreaterThan(25_000);
  }, 15_000);
});

describe("lista de pagos de Libélula", () => {
  it("pide días enteros de Bolivia, con uno más al final por la zona horaria sin confirmar", async () => {
    vi.setSystemTime(new Date("2026-12-31T02:00:00Z")); // 30/12, 22:00 en La Paz
    const t = preparar();
    await t.correr();
    expect(t.falso.llamadas.at(-1)).toMatchObject({
      url: "https://api.libelula.bo/rest/deuda/consultar_pagos",
      init: { method: "POST", redirect: "error" },
      cuerpo: { fecha_inicial: "2026-11-30 00:00:00", fecha_final: "2026-12-31 23:59:59" },
    });
  });

  it("avisa si no puede saber si la lista está completa", async () => {
    const t = preparar();
    t.falso.proxima = () => Response.json({ error: 0, mensaje: "Consulta exitosa", datos: [] });
    expect(await t.correr()).toBe(true);
    expect(registros()).toContainEqual(expect.objectContaining({ severity: "WARNING", message: expect.stringContaining("no dijo cuántos pagos") }));
  });

  it("rechaza una lista con más pagos de los que se pueden revisar", async () => {
    const t = preparar();
    t.falso.proxima = () => Response.json({ error: 0, mensaje: "5001 pagos encontrados.", datos: Array.from({ length: 5_001 }, () => ({ monto_pagado: 1 })) });
    await expect(t.d.tarjeta!.proveedor.pagosRecibidos(AHORA, AHORA)).rejects.toMatchObject({ codigo: "RESPUESTA_INVALIDA" });
  });

  it("admite listas más largas que las demás respuestas, con un tope", async () => {
    const t = preparar();
    const ver = (n: number) => {
      t.falso.pagosExtra.splice(0, Infinity, ...Array.from({ length: n }, (_, i) => ({ identificador: `x${i}`, id_transaccion: `lib-${i}`, monto_pagado: 1, relleno: "x".repeat(400) })));
      return t.d.tarjeta!.proveedor.pagosRecibidos(AHORA, AHORA);
    };
    expect(await ver(1_000)).toHaveLength(1_000);
    await expect(ver(4_000)).rejects.toMatchObject({ codigo: "RESPUESTA_ILEGIBLE" });
  });
});

describe("pagos ya anotados", () => {
  const pago = { ref: REF, transactionId: INTENTO };
  const nota = (body: string, res_id = 12) => ({ id: 900 + res_id, model: "sale.order", res_id, body, date: "2026-12-30 10:00:00" });

  it.each([
    ["confirmó su orden", "sale", nota(`[pago:libelula:${INTENTO}]`), true],
    ["está por revisar", "draft", nota(`[revisar:libelula:${INTENTO}]`), true],
    ["confirmó una orden que luego se anuló", "cancel", nota(`[pago:libelula:${INTENTO}]`), false],
    ["la orden volvió a borrador", "draft", nota(`[pago:libelula:${INTENTO}]`), false],
    ["figura en otra orden", "sale", nota(`[pago:libelula:${INTENTO}]`, 13), false],
    ["es de otro proveedor", "sale", nota(`[pago:manejoqr:${INTENTO}]`), false],
    ["el identificador solo empieza igual", "sale", nota(`[pago:libelula:${INTENTO}9]`), false],
    ["solo consta el cobro emitido", "sale", nota(`Cobro con tarjeta emitido (libelula) — transacción ${INTENTO}`), false],
  ])("si %s", async (_, state, mensaje, esperado) => {
    const t = preparar();
    t.so.state = state;
    t.orden(13, { state: "sale" });
    t.bd["mail.message"] = [mensaje];
    expect((await t.d.commerce.pagosAnotados("libelula", [pago, { ref: "S00013", transactionId: "otra" }])).has(INTENTO)).toBe(esperado);
  });

  it("usa dos lecturas para cualquier cantidad de pagos, y ninguna si no hay", async () => {
    const t = preparar();
    await t.d.commerce.pagosAnotados("libelula", []);
    expect(t.odoo.llamadas).toHaveLength(0);
    await t.d.commerce.pagosAnotados("libelula", Array.from({ length: 200 }, () => pago));
    expect(t.odoo.llamadas.map((l) => `${l.model}.${l.method}`)).toEqual(["sale.order.search_read", "mail.message.search_read"]);
  });

  it("con dos órdenes de la misma referencia no da nada por resuelto", async () => {
    const t = preparar();
    t.so.state = "sale";
    t.orden(14, { name: REF, state: "sale" });
    t.bd["mail.message"] = [nota(`[pago:libelula:${INTENTO}]`)];
    expect((await t.d.commerce.pagosAnotados("libelula", [pago])).size).toBe(0);
  });

  it("si la lectura llega a su tope o falla, lanza", async () => {
    const t = preparar();
    t.bd["mail.message"] = Array.from({ length: 5_000 }, (_, i) => ({ ...nota("[pago:libelula:x]"), id: i + 1 }));
    await expect(t.d.commerce.pagosAnotados("libelula", [pago])).rejects.toThrow(/de una vez/);
    t.fallas.add("mail.message.search_read");
    await expect(t.d.commerce.pagosAnotados("libelula", [pago])).rejects.toThrow();
  });

  it("en modo semilla", async () => {
    const semilla = new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 });
    const crear = async () => (await semilla.createOrder({ quote: { lines: [], total: 1 } as never, customer: { name: "Ana", email: "a@ejemplo.bo", phone: "70000000" } })).ref;
    const [a, b, c] = [await crear(), await crear(), await crear()];
    await semilla.markPaid(a, { provider: "libelula", transactionId: "t1", paidAt: "2026-12-30T10:00:00Z" });
    await semilla.recordUnmatchedPayment(b, { provider: "libelula", transactionId: "t2", reason: "no_vigente" });
    await semilla.attachPayment(c, { provider: "libelula", transactionId: "t3", amountBob: 1, rate: 1, rateDate: null });
    const pagos = [{ ref: a, transactionId: "t1" }, { ref: b, transactionId: "t2" }, { ref: c, transactionId: "t3" }, { ref: "no-existe", transactionId: "t4" }];
    expect([...(await semilla.pagosAnotados("libelula", pagos))]).toEqual(["t1", "t2"]);
  });
});
