/**
 * Comprobación de solo lectura del Odoo real: permisos del usuario del sitio, correo
 * normalizado de las fichas y notas de los pedidos. La ejecuta `scripts/comprobar-odoo.mts`.
 *
 * Los permisos se preguntan con `has_access` (Odoo 18 o superior), sin ejecutar la acción.
 * El resultado lleva cantidades y números de pedido o de ficha, nunca nombres ni correos.
 */
import type { Dominio } from "./client";
import { OdooClient, OdooError } from "./client.ts";
import { leerRastro, MARCA_REVISION, NOTA_COMPRA, NOTA_QR, NOTA_TARJETA, ORIGEN, primerTexto } from "./notas.ts";

/** Únicos métodos que se pueden llamar. Ninguno escribe. */
const METODOS_DE_LECTURA = new Set(["search_read", "search_count", "read", "fields_get", "has_access", "has_group", "context_get"]);

/** Cliente que rechaza, sin llamar a Odoo, todo método que no sea de lectura. */
export class OdooSoloLectura extends OdooClient {
  override async call<T = unknown>(model: string, method: string, p: Parameters<OdooClient["call"]>[2] = {}): Promise<T> {
    if (!METODOS_DE_LECTURA.has(method)) throw new OdooError(`Método no permitido en modo de solo lectura: ${method}`);
    // El modelo va en la dirección de json2: con «/» o «#» se llegaría a otro método.
    if (!/^[a-z0-9_.]+$/.test(model)) throw new OdooError("Nombre de modelo no válido");
    return super.call<T>(model, method, p);
  }
}

/** `sin_comprobar`: faltan datos o no se pudo preguntar. No equivale a «bien». */
export type Resultado = "bien" | "falla" | "sin_comprobar";

export interface Comprobacion {
  titulo: string;
  resultado: Resultado;
  detalle: string;
}

export interface OpcionesComprobacion {
  modeloContacto: string;
  /** Número de un pedido asignado a otro vendedor, para probar que no se omite en silencio. */
  pedidoDeOtroVendedor?: string;
}

/** Pedidos recientes que se miran de cada clase. */
const MUESTRA = 100;
/** Números que se muestran como ejemplo en un detalle. */
const EJEMPLOS = 5;

type Pedido = { id: number; name: string; reference: string | false; user_id: [number, string] | false };

const ejemplos = (v: (string | number)[]) => `${v.slice(0, EJEMPLOS).join(", ")}${v.length > EJEMPLOS ? "…" : ""}`;

/** Sin el mensaje de Odoo cuando respondió él: un error de acceso puede traer nombres de personas. */
const motivo = (e: unknown) => {
  if (!(e instanceof OdooError)) return "error inesperado";
  if (e.odooName) return e.odooName;
  return e.status ? `HTTP ${e.status}` : e.message;
};

export async function comprobarOdoo(odoo: OdooSoloLectura, o: OpcionesComprobacion): Promise<Comprobacion[]> {
  const lista: Comprobacion[] = [];
  const anotar = (titulo: string, resultado: Resultado, detalle: string) => void lista.push({ titulo, resultado, detalle });
  /** Un error en una comprobación no detiene las demás. */
  const comprobar = async (titulo: string, f: () => Promise<[Resultado, string]>) => {
    try {
      anotar(titulo, ...(await f()));
    } catch (e) {
      const denegado = e instanceof OdooError && Boolean(e.odooName?.endsWith("AccessError"));
      anotar(titulo, denegado ? "falla" : "sin_comprobar", `No se pudo consultar (${motivo(e)})`);
    }
  };
  const contar = async (modelo: string, domain: Dominio) => {
    const n = await odoo.call<number>(modelo, "search_count", { kwargs: { domain } });
    if (typeof n !== "number") throw new OdooError("Odoo no devolvió una cantidad");
    return n;
  };
  const puede = async (modelo: string, operation: string, ids: number[] = []) =>
    (await odoo.call<boolean>(modelo, "has_access", { ids, kwargs: { operation } })) === true;
  const pedidos = (domain: Dominio) =>
    odoo.searchRead<Pedido>("sale.order", domain, { fields: ["name", "reference", "user_id"], order: "id desc", limit: MUESTRA });
  const notasDe = async (ids: number[]) => {
    const filas = await odoo.searchRead<{ res_id: number; body: string | false }>(
      "mail.message",
      [["model", "=", "sale.order"], ["res_id", "in", ids]],
      { fields: ["res_id", "body"] },
    );
    return Map.groupBy(filas, (n) => n.res_id);
  };

  // --- Quién es el usuario de la clave ---
  let uid: number | null = null;
  await comprobar("Usuario de la clave", async () => {
    const contexto = await odoo.call<{ uid?: number }>("res.users", "context_get");
    if (typeof contexto?.uid !== "number") return ["sin_comprobar", "Odoo no dijo de qué usuario es la clave"];
    uid = contexto.uid;
    const grupo = (id: string) => odoo.call<boolean>("res.users", "has_group", { ids: [contexto.uid!], kwargs: { group_ext_id: id } });
    for (const g of ["base.group_system", "base.group_erp_manager", "sales_team.group_sale_manager"]) {
      if (await grupo(g)) return ["falla", `Es administrador (${g}): use la clave del usuario del sitio, o quítele ese permiso`];
    }
    if (!(await grupo("base.group_user"))) return ["falla", "No es un usuario interno: Odoo le oculta las notas internas"];
    return ["bien", "Usuario interno; no administra Ajustes, accesos ni Ventas"];
  });
  await comprobar("Ve los pedidos de todos los vendedores", async () => {
    if (uid === null) return ["sin_comprobar", "No se conoce el usuario de la clave"];
    const todos = await odoo.call<boolean>("res.users", "has_group", { ids: [uid], kwargs: { group_ext_id: "sales_team.group_sale_salesman_all_leads" } });
    return todos ? ["bien", "Tiene «Usuario: todos los documentos»"] : ["falla", "Falta «Usuario: todos los documentos» en Ventas: Odoo le oculta pedidos sin avisar"];
  });

  // --- Permisos, preguntados sin usarlos ---
  const permisos: [string, string, string, string][] = [
    ["res.partner", "create", "Crear fichas de clientes", "Toda compra de un cliente nuevo fallaría: falta CRM instalado o, sin CRM, «Creación» en Contactos"],
    ["sale.order", "create", "Crear pedidos", "Ninguna compra se registraría"],
    ["sale.order", "write", "Confirmar y anular pedidos (en general)", "No podría confirmar un pago ni anular un pedido"],
    ["mail.message", "read", "Leer notas (en general)", "La tarea diaria no vería los pagos por revisar"],
    [o.modeloContacto, "create", "Crear contactos del formulario", "El formulario de contacto fallaría"],
  ];
  for (const [modelo, operacion, titulo, siFalta] of permisos) {
    await comprobar(titulo, async () => ((await puede(modelo, operacion)) ? ["bien", `${modelo}: ${operacion}`] : ["falla", siFalta]));
  }

  // --- Correo normalizado de las fichas ---
  await comprobar("Leer y filtrar fichas por correo normalizado", async () => {
    const campos = await odoo.call<Record<string, unknown>>("res.partner", "fields_get", { kwargs: { allfields: ["email_normalized"], attributes: ["type"] } });
    if (!campos?.email_normalized) return ["falla", "El usuario no ve el campo email_normalized: ninguna compra se registraría"];
    const [ficha] = await odoo.searchRead<{ id: number; email_normalized: string | false }>("res.partner", [["email_normalized", "!=", false]], { fields: ["email_normalized"], limit: 1 });
    if (!ficha) return ["sin_comprobar", "Ve el campo, pero no hay fichas con correo para probar el filtro"];
    const iguales = await contar("res.partner", [["id", "=", ficha.id], ["email_normalized", "=", ficha.email_normalized]]);
    return iguales === 1 ? ["bien", "El filtro encuentra la ficha"] : ["falla", "El filtro no encuentra una ficha que sí tiene ese correo"];
  });
  await comprobar("Fichas importadas con correo normalizado", async () => {
    const conCorreo = await contar("res.partner", [["email", "!=", false]]);
    if (!conCorreo) return ["sin_comprobar", "Todavía no hay fichas con correo"];
    const dominio = [["email", "!=", false], ["email_normalized", "=", false]];
    const sin = await contar("res.partner", dominio);
    if (!sin) return ["bien", `${conCorreo} fichas visibles con correo, todas normalizadas. Compare ese número con la pantalla de Odoo: las archivadas y las de otra compañía no se ven`];
    const filas = await odoo.searchRead<{ id: number }>("res.partner", dominio, { fields: ["id"], order: "id asc", limit: EJEMPLOS + 1 });
    return ["falla", `${sin} de ${conCorreo} fichas visibles sin normalizar (correo mal escrito o importación incompleta); el sitio crearía otra ficha. Números: ${ejemplos(filas.map((f) => f.id))}`];
  });

  // --- Pedidos y notas ---
  /** Permiso de modificar (el que exige anular) y notas visibles, sobre pedidos concretos. */
  const revisar = async (filas: Pedido[], delSitio: boolean): Promise<[Resultado, string]> => {
    const ids = filas.map((p) => p.id);
    if (!(await puede("sale.order", "write", ids))) return ["falla", `No puede modificar todos los ${ids.length} pedidos mirados: no podría anularlos`];
    const notas = await notasDe(ids);
    const mudos = filas.filter((p) => !notas.has(p.id)).map((p) => p.name);
    if (mudos.length) {
      const detalle = `${mudos.length} de ${ids.length} pedidos sin ninguna nota visible: ${ejemplos(mudos)}`;
      // El sitio siempre anota los suyos. Odoo anota la creación de los demás, salvo los importados.
      return delSitio ? ["falla", detalle] : ["sin_comprobar", `${detalle}. Ábralos en Odoo: si ahí tienen notas, el usuario no las ve; si se importaron, es normal`];
    }
    return ["bien", `${ids.length} pedidos: tiene permiso para modificarlos y lee sus notas`];
  };
  await comprobar("Pedidos del sitio: anular y leer notas", async () => {
    const filas = await pedidos([["origin", "=", ORIGEN]]);
    return filas.length ? revisar(filas, true) : ["sin_comprobar", "Todavía no hay pedidos del sitio: repita después de la compra de prueba"];
  });
  await comprobar("Pedidos de otros vendedores: anular y leer notas", async () => {
    if (uid === null) return ["sin_comprobar", "No se conoce el usuario de la clave"];
    if (o.pedidoDeOtroVendedor) {
      const filas = await pedidos([["name", "=", o.pedidoDeOtroVendedor]]);
      if (!filas.length) return ["falla", `El usuario no ve el pedido ${o.pedidoDeOtroVendedor}; compruebe también que el número exista`];
      // Odoo asigna al usuario del sitio los pedidos que este crea.
      if (filas.some((p) => !p.user_id || p.user_id[0] === uid)) return ["sin_comprobar", `El pedido ${o.pedidoDeOtroVendedor} no está asignado a otro vendedor: indique uno que sí lo esté`];
      return revisar(filas, false);
    }
    const filas = await pedidos([["user_id", "!=", false], ["user_id", "!=", uid]]);
    return filas.length ? revisar(filas, false) : ["sin_comprobar", "No ve ninguno: indique uno con --pedido-de-otro S00012"];
  });
  await comprobar("Formato guardado de las notas del sitio", async () => {
    const filas = await pedidos([["origin", "=", ORIGEN]]);
    if (!filas.length) return ["sin_comprobar", "Todavía no hay pedidos del sitio"];
    const notas = await notasDe(filas.map((p) => p.id));
    const ilegibles = filas.filter((p) => leerRastro(p.reference || null, (notas.get(p.id) ?? []).map((n) => n.body)).rastro === "desconocido").map((p) => p.name);
    if (ilegibles.length) return ["falla", `La limpieza no entendería las notas de ${ejemplos(ilegibles)}: falta «${NOTA_COMPRA}» o cambió el formato`];
    const cuerpos = [...notas.values()].flat().map((n) => n.body || "");
    // En un pedido pagado, `leerRastro` responde «revisar» sin mirar si el QR se leyó: se comprueba nota por nota.
    if (cuerpos.some((c) => primerTexto(c).startsWith(NOTA_QR) && leerRastro(null, [c]).cobrosQr.length !== 1)) {
      return ["falla", `Una nota de «${NOTA_QR}» cambió de formato: la limpieza no sabría qué cobro consultar`];
    }
    /** Clase de nota, cómo empieza y la marca que debe conservar. */
    const clases: [string, RegExp, string][] = [
      ["QR emitido", new RegExp(`^${NOTA_QR}`), ""],
      ["cobro con tarjeta", new RegExp(`^${NOTA_TARJETA}`), ""],
      ["pago confirmado", /^Pago (QR|con tarjeta) confirmado/, "[pago:"],
      ["REVISAR", /^REVISAR:/, MARCA_REVISION],
    ];
    const faltan: string[] = [];
    for (const [nombre, inicio, marca] of clases) {
      const suyas = cuerpos.filter((c) => inicio.test(primerTexto(c)));
      if (!suyas.length) faltan.push(nombre);
      if (suyas.some((c) => !c.includes(marca))) return ["falla", `Una nota de «${nombre}» no tiene su marca ${marca}…]: un mismo pago se anotaría dos veces. Si la escribió una persona, no es un problema`];
    }
    return faltan.length ? ["sin_comprobar", `Las notas que hay se leen bien. Faltan ejemplos de: ${faltan.join(", ")}`] : ["bien", "Hay ejemplos de todas las notas y conservan su formato"];
  });

  return lista;
}
