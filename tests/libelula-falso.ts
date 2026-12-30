/**
 * Libélula simulado en memoria, con la forma de los ejemplos de la guía v2.145.
 * Las pruebas nunca apuntan al servicio real: la guía no ofrece un ambiente separado.
 */

export interface DeudaFalsa {
  identificador: string;
  valor_total: number;
  moneda: string;
  pagado: boolean;
  deuda_expirada: boolean;
  fecha_pago: string | null;
  forma_pago: string;
  url_pasarela_pagos: string;
}

type Cuerpo = Record<string, unknown> & { lineas_detalle_deuda?: { cantidad: number; costo_unitario: number }[] };

export class LibelulaFalso {
  readonly deudas = new Map<string, DeudaFalsa>();
  readonly llamadas: { url: string; init: RequestInit; cuerpo: Cuerpo }[] = [];
  /** Respuesta forzada para la próxima llamada (error HTTP, JSON roto, corte de red…). */
  proxima: (() => Response | Promise<Response>) | null = null;
  /** Cómo responde ante un identificador repetido; la guía no lo documenta. */
  duplicado: "existente" | "error" | "silencioso" = "existente";
  urlPasarela = "https://pagos.libelula.bo/?id=";

  constructor(private readonly appkey: string) {}

  readonly fetch: typeof fetch = async (entrada, init = {}) => {
    const url = String(entrada);
    const cuerpo = JSON.parse(String(init.body)) as Cuerpo;
    this.llamadas.push({ url, init, cuerpo });
    if (this.proxima) {
      const f = this.proxima;
      this.proxima = null;
      return f();
    }
    if (cuerpo.appkey !== this.appkey) return Response.json({ error: 1, mensaje: "Appkey inválido" });
    if (url.endsWith("/rest/deuda/registrar")) return this.registrar(cuerpo);
    if (url.endsWith("/rest/deuda/consultar_deudas/por_identificador")) return this.consultar(cuerpo);
    return new Response("no encontrado", { status: 404 });
  };

  pagar(identificador: string, fecha = "2026-12-30 10:15:00") {
    const d = this.deudas.get(identificador);
    if (!d) throw new Error("Deuda simulada inexistente");
    Object.assign(d, { pagado: true, fecha_pago: fecha, forma_pago: "TARJETA DE CRÉDITO O DÉBITO" });
  }

  private registrar(c: Cuerpo): Response {
    const identificador = String(c.identificador);
    const previa = this.deudas.get(identificador);
    if (previa) {
      return this.duplicado === "error"
        ? Response.json({ error: 1, existente: 1, mensaje: `Deuda ya registrada para ${String(c.email_cliente)}` })
        : Response.json({ error: 0, ...(this.duplicado === "existente" && { existente: 1 }), mensaje: "Deuda existente", url_pasarela_pagos: previa.url_pasarela_pagos });
    }
    const deuda: DeudaFalsa = {
      identificador,
      valor_total: (c.lineas_detalle_deuda ?? []).reduce((s, l) => s + l.cantidad * l.costo_unitario, 0),
      moneda: String(c.moneda ?? "BOB"),
      pagado: false,
      deuda_expirada: false,
      fecha_pago: null,
      forma_pago: "",
      url_pasarela_pagos: `${this.urlPasarela}${this.deudas.size + 1}`,
    };
    this.deudas.set(identificador, deuda);
    return Response.json({
      error: 0,
      existente: 0,
      mensaje: "Deuda registrada con éxito.",
      codigo_recaudacion: "100000001",
      id_transaccion: "00000000-0000-4000-8000-000000000001",
      url_pasarela_pagos: deuda.url_pasarela_pagos,
    });
  }

  private consultar(c: Cuerpo): Response {
    const d = this.deudas.get(String(c.identificador));
    return d
      ? Response.json({ error: 0, existente: 0, mensaje: "1 deuda encontrada.", datos: d })
      : Response.json({ error: 1, mensaje: "Deuda no encontrada", datos: null });
  }
}
