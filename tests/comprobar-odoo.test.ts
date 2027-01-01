import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { comprobarOdoo, OdooSoloLectura, type OpcionesComprobacion } from "@/lib/odoo/comprobacion";
import { bdEjemplo, crearOdooFalso, type Bd, type OpcionesOdooFalso } from "./odoo-falso";

/** Comprobación de solo lectura del Odoo real, probada con el Odoo simulado. */

const CLAVE = "clave-api-de-prueba-0123456789";
const LECTURA = ["search_read", "search_count", "fields_get", "has_access", "has_group", "context_get", "authenticate"];
const GRUPOS = ["base.group_user", "sales_team.group_sale_salesman_all_leads"];
const TODOS = "Ve los pedidos de todos los vendedores";
const FILTRO = "Leer y filtrar fichas por correo normalizado";
const FICHAS = "Fichas importadas con correo normalizado";
const DEL_SITIO = "Pedidos del sitio: anular y leer notas";
const DE_OTROS = "Pedidos de otros vendedores: anular y leer notas";
const FORMATO = "Formato guardado de las notas del sitio";

/** Un pedido del sitio por cada rastro que deja un cobro, y uno de otro vendedor. */
function bdCompleta(): Bd {
  const pedido = (id: number, reference: string | false, extra = {}) => ({ id, name: `S${id}`, origin: "walisuma.bo", state: "draft", reference, user_id: false, ...extra });
  const nota = (id: number, res_id: number, body: string) => ({ id, model: "sale.order", res_id, body });
  return {
    ...bdEjemplo(),
    "res.users": [],
    "sale.order": [pedido(1, "manejoqr:tx1"), pedido(2, "libelula:tx2"), pedido(3, "manejoqr:tx3", { state: "sale" }), pedido(5, "manejoqr:tx5"), pedido(4, false, { origin: false, user_id: [9, "Otra persona"] })],
    "mail.message": [
      nota(11, 1, "<p>QR emitido (manejoqr) por Bs 100.00 — tipo de cambio 11.8 — transacción tx1</p>"),
      nota(12, 2, "<p>Cobro con tarjeta emitido (libelula) por Bs 100.00 — tipo de cambio 11.8 — transacción tx2</p>"),
      nota(13, 3, "<p>Pago QR confirmado (manejoqr) — transacción tx3 [pago:manejoqr:tx3]</p>"),
      nota(15, 5, "<p>REVISAR: el monto pagado no es el solicitado. Bs 90.00 por QR (manejoqr) — transacción tx5 [revisar:manejoqr:tx5]</p>"),
      nota(14, 4, "<p>Orden de venta creada</p>"),
    ],
  };
}

async function correr(bd = bdCompleta(), falso: OpcionesOdooFalso = {}, o: Partial<OpcionesComprobacion> = {}, protocol: "json2" | "jsonrpc" = "json2") {
  const odoo = crearOdooFalso(bd, { grupos: GRUPOS, ...falso });
  const cliente = new OdooSoloLectura({ url: "https://odoo.test", db: "prueba", apiKey: CLAVE, login: "web@ejemplo.bo", protocol, fetchImpl: odoo.fetchImpl });
  const lista = await comprobarOdoo(cliente, { modeloContacto: "crm.lead", ...o });
  const de = (titulo: string) => lista.find((c) => c.titulo === titulo)!;
  return { lista, de, llamadas: odoo.llamadas };
}

describe("comprobación del Odoo real", () => {
  it.each(["json2", "jsonrpc"] as const)("con todo en orden da todo bien y solo lee (%s)", async (protocolo) => {
    const bd = bdCompleta();
    const antes = structuredClone(bd);
    const { lista, llamadas } = await correr(bd, {}, {}, protocolo);
    expect(lista.filter((c) => c.resultado !== "bien")).toEqual([]);
    expect(lista).toHaveLength(12);
    expect(llamadas.filter((l) => !LECTURA.includes(l.method))).toEqual([]);
    expect(bd).toEqual(antes);
  });

  it("el cliente rechaza, sin llamar a Odoo, todo lo que no sea leer", async () => {
    const { fetchImpl, llamadas } = crearOdooFalso(bdCompleta());
    const c = new OdooSoloLectura({ url: "https://odoo.test", db: "prueba", apiKey: CLAVE, protocol: "json2", fetchImpl });
    await expect(c.create("res.partner", { name: "x" })).rejects.toThrow("solo lectura");
    await expect(c.write("sale.order", [1], { state: "cancel" })).rejects.toThrow("solo lectura");
    for (const m of ["action_cancel", "action_confirm", "message_post", "unlink"]) await expect(c.call("sale.order", m, { ids: [1] })).rejects.toThrow("solo lectura");
    await expect(c.call("sale.order/action_cancel#", "has_access")).rejects.toThrow("modelo");
    expect(llamadas).toEqual([]);
  });

  it("falla con la clave del administrador, con un usuario externo y sin «todos los documentos»", async () => {
    for (const g of ["base.group_system", "base.group_erp_manager", "sales_team.group_sale_manager"]) {
      expect((await correr(undefined, { grupos: [...GRUPOS, g] })).de("Usuario de la clave")).toMatchObject({ resultado: "falla", detalle: expect.stringContaining(g) });
    }
    const { de } = await correr(undefined, { grupos: [] });
    expect(de("Usuario de la clave").resultado).toBe("falla");
    expect(de(TODOS).resultado).toBe("falla");
  });

  it("señala el permiso que falta, sin intentar la acción", async () => {
    const { lista, llamadas } = await correr(undefined, { sinAcceso: (m, op) => m === "res.partner" && op === "create" });
    expect(lista.filter((c) => c.resultado !== "bien").map((c) => c.titulo)).toEqual(["Crear fichas de clientes"]);
    expect(llamadas.some((l) => l.method === "create")).toBe(false);
  });

  it("falla si no puede anular un pedido concreto, aunque tenga el permiso general", async () => {
    const { de } = await correr(undefined, { sinAcceso: (m, op, ids) => m === "sale.order" && op === "write" && ids.includes(4) });
    expect(de("Confirmar y anular pedidos (en general)").resultado).toBe("bien");
    expect(de(DEL_SITIO).resultado).toBe("bien");
    expect(de(DE_OTROS).resultado).toBe("falla");
  });

  it("cuenta las fichas sin correo normalizado y no muestra datos personales", async () => {
    const bd = bdCompleta();
    bd["res.partner"].push({ id: 51, name: "Ana Secreta", email: "ana@ejemplo.bo", email_normalized: false }, { id: 52, name: "Sin correo", email: false });
    const { lista, de } = await correr(bd);
    expect(de(FICHAS)).toMatchObject({ resultado: "falla", detalle: expect.stringMatching(/^1 de 2 .*Números: 51$/) });
    expect(de(FILTRO).resultado).toBe("bien");
    expect(JSON.stringify(lista)).not.toMatch(/ana|@|Cliente Existente|Otra persona/i);
  });

  it("no da por bueno un pedido sin notas visibles: falla si es del sitio, sin comprobar si es ajeno", async () => {
    for (const [id, titulo, resultado] of [[1, DEL_SITIO, "falla"], [4, DE_OTROS, "sin_comprobar"]] as const) {
      const bd = bdCompleta();
      bd["mail.message"] = bd["mail.message"].filter((n) => n.res_id !== id);
      expect((await correr(bd)).de(titulo)).toMatchObject({ resultado, detalle: expect.stringContaining(`S${id}`) });
    }
  });

  it("falla si el pedido indicado de otro vendedor no se ve, y lo revisa si se ve", async () => {
    expect((await correr(undefined, {}, { pedidoDeOtroVendedor: "S99" })).de(DE_OTROS).resultado).toBe("falla");
    expect((await correr(undefined, {}, { pedidoDeOtroVendedor: "S4" })).de(DE_OTROS).resultado).toBe("bien");
  });

  it("no acepta como ajeno un pedido sin vendedor o del propio usuario", async () => {
    const bd = bdCompleta();
    bd["sale.order"][0].user_id = [2, "Usuario del sitio"];
    for (const n of ["S1", "S2"]) expect((await correr(bd, {}, { pedidoDeOtroVendedor: n })).de(DE_OTROS).resultado, n).toBe("sin_comprobar");
  });

  it("falla si una nota perdió su marca, y dice qué ejemplos faltan", async () => {
    for (const [i, marca] of [[2, "[pago:manejoqr:tx3]"], [3, "[revisar:manejoqr:tx5]"]] as const) {
      const bd = bdCompleta();
      bd["mail.message"][i].body = String(bd["mail.message"][i].body).replace(marca, "");
      expect((await correr(bd)).de(FORMATO).resultado, marca).toBe("falla");
    }
    const bd = bdCompleta();
    bd["sale.order"] = bd["sale.order"].filter((o) => o.id !== 2);
    expect((await correr(bd)).de(FORMATO)).toMatchObject({ resultado: "sin_comprobar", detalle: expect.stringMatching(/de: cobro con tarjeta$/) });
  });

  it("falla si Odoo guarda la nota del QR con otro formato", async () => {
    const bd = bdCompleta();
    bd["mail.message"][0].body = "<p>QR emitido (manejoqr) por Bs 100.00 — transacción <b>tx1</b></p>";
    expect((await correr(bd)).de(FORMATO)).toMatchObject({ resultado: "falla", detalle: expect.stringContaining("S1") });
  });

  it("falla si la nota del QR cambió de formato, aunque el pedido ya esté pagado", async () => {
    const bd = bdCompleta();
    bd["mail.message"].push({ id: 16, model: "sale.order", res_id: 3, body: "<p>QR emitido (manejoqr) por Bs 100.00 — transacción <b>tx3</b></p>" });
    expect((await correr(bd)).de(FORMATO)).toMatchObject({ resultado: "falla", detalle: expect.stringContaining("QR emitido") });
  });

  it("sin datos dice «sin comprobar», nunca «bien»", async () => {
    const { de } = await correr({ "res.partner": [], "sale.order": [] });
    for (const t of [FILTRO, FICHAS, DEL_SITIO, DE_OTROS, FORMATO]) expect(de(t).resultado, t).toBe("sin_comprobar");
  });

  it("un acceso denegado es una falla y no detiene el resto; otro error queda sin comprobar", async () => {
    const { lista, de } = await correr(undefined, { fallar: (m, metodo) => m === "mail.message" && metodo === "search_read" });
    expect(de(DEL_SITIO)).toMatchObject({ resultado: "falla", detalle: expect.stringContaining("AccessError") });
    expect(lista).toHaveLength(12);
    const caido = new OdooSoloLectura({ url: "https://odoo.test", db: "p", apiKey: CLAVE, protocol: "json2", fetchImpl: async () => Promise.reject(new Error("caído")) });
    expect((await comprobarOdoo(caido, { modeloContacto: "crm.lead" })).every((c) => c.resultado === "sin_comprobar")).toBe(true);
  });
});

// Cada caso arranca Node: con la máquina cargada, los 5 s de Vitest no alcanzan.
describe("scripts/comprobar-odoo.mts", { timeout: 60_000 }, () => {
  const ejecutar = (env: Record<string, string>) =>
    new Promise<{ codigo: number; salida: string }>((listo) => {
      const hijo = execFile(process.execPath, [path.resolve(import.meta.dirname, "../scripts/comprobar-odoo.mts")], { env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv }, (_e, out, err) =>
        listo({ codigo: hijo.exitCode ?? -1, salida: out + err }),
      );
    });

  it("se ejecuta con Node, informa y termina en 0; con una falla termina en 1", async () => {
    for (const [grupos, codigo] of [[GRUPOS, 0], [[], 1]] as const) {
      const { fetchImpl } = crearOdooFalso(bdCompleta(), { grupos: [...grupos] });
      const servidor = createServer(async (req, res) => {
        let body = "";
        for await (const parte of req) body += parte;
        const r = await fetchImpl(`http://localhost${req.url}`, { method: "POST", headers: req.headers as Record<string, string>, body });
        res.writeHead(r.status, { "content-type": "application/json" }).end(await r.text());
      });
      await new Promise<void>((listo) => servidor.listen(0, "127.0.0.1", listo));
      try {
        const r = await ejecutar({ ODOO_URL: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, ODOO_DB: "prueba", ODOO_API_KEY: CLAVE });
        expect(r.salida).toContain(codigo ? "FALLA" : "Bien: 12 · Falla: 0 · Sin comprobar: 0");
        expect(r.salida).not.toContain(CLAVE);
        expect(r.codigo).toBe(codigo);
      } finally {
        servidor.close();
      }
    }
  });

  it("sin variables o sin HTTPS termina en 2 y no se conecta", async () => {
    expect(await ejecutar({})).toMatchObject({ codigo: 2, salida: expect.stringContaining("ODOO_URL") });
    expect(await ejecutar({ ODOO_URL: "http://odoo.test", ODOO_DB: "p", ODOO_API_KEY: CLAVE })).toMatchObject({ codigo: 2, salida: expect.stringContaining("HTTPS") });
  });
});
