"use client";

import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { QrParaCliente } from "@/lib/checkout/servicio";
import type { AccionAntiBot } from "@/lib/anti-bot";
import { fechaCorta, formatoBob, formatoUsd } from "@/lib/currency";
import { CABECERA_TOKEN_PEDIDO, guardarToken, rutaPedido, tokenDeUbicacion, tokenGuardado, vencimientoDeToken } from "@/lib/pedido-token";
import { ajustarDesfase, desfaseReloj, tiempoRestante } from "@/lib/reloj";
import { claveQr } from "./FormularioPago";
import { useAntiBot } from "./useAntiBot";

interface Resumen {
  ref: string;
  status: "pending_payment" | "paid" | "cancelled";
  customerName: string;
  lines: { name: string; quantity: number; unitPrice: number; subtotal: number }[];
  total: number;
  currency: string;
  payment: { status: "pending" | "paid" | "expired" | "failed" | "review"; paidAt: string | null } | null;
  /** Solo con la tarjeta encendida: se ofrece, o ya es el cobro vigente. */
  card?: "available" | "current";
}

const SIN_ENLACE =
  "Si completó el pago, lo confirmaremos y le escribiremos: no vuelva a pagar. Para ver su pedido, abra el enlace que guardó o contáctenos.";

/** La pasarela devuelve al cliente a esta página con `?retorno=tarjeta`; no prueba ningún pago. */
const vuelveDeTarjeta = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("retorno") === "tarjeta";

function leerQr(ref: string): QrParaCliente | null {
  try {
    return JSON.parse(sessionStorage.getItem(claveQr(ref)) ?? "null");
  } catch {
    return null;
  }
}

/** Botón para emitir otro cobro; solo aquí se pide la verificación anti-bot. */
function BotonCobro({ accion, texto, enCurso, ocupado, cobrar }: {
  accion: AccionAntiBot;
  texto: string;
  enCurso: string;
  ocupado: boolean;
  cobrar: (cabeceras: Record<string, string>) => Promise<void>;
}) {
  const antiBot = useAntiBot(accion);
  return (
    <>
      {antiBot.control}
      <button
        type="button"
        className="boton-solido mt-5"
        disabled={ocupado || !antiBot.listo}
        onClick={async () => {
          await cobrar(antiBot.cabeceras);
          antiBot.reiniciar();
        }}
      >
        {ocupado ? enCurso : texto}
      </button>
    </>
  );
}

/** Copia el enlace completo: la dirección visible no lleva el token mientras el anti-bot está en la página. */
function CopiarEnlace({ obtener }: { obtener: () => string }) {
  const [estado, setEstado] = useState<"" | "Enlace copiado" | "No se pudo copiar">("");
  return (
    <>
      <button
        type="button"
        className="mt-2 block text-[12px] text-cafe underline"
        onClick={() =>
          (navigator.clipboard?.writeText(obtener()) ?? Promise.reject()).then(
            () => setEstado("Enlace copiado"),
            () => setEstado("No se pudo copiar"),
          )
        }
      >
        Copiar enlace
      </button>
      <span role="status" className="text-[12px]">{estado}</span>
    </>
  );
}

export function EstadoPedido() {
  const { ref: refCodificada } = useParams<{ ref: string }>();
  const ref = decodeURIComponent(refCodificada);
  // El token viaja en el fragmento (#t=), que solo existe en el navegador. Se lee en un efecto y
  // no al dibujar: tras router.push, el App Router escribe la URL nueva después del primer dibujo.
  const token = useRef("");
  const [resumen, setResumen] = useState<Resumen | null>(null);
  // El QR emitido viaja en sessionStorage; solo se muestra tras la primera consulta (sin desajuste de hidratación).
  const [qr, setQr] = useState<QrParaCliente | null>(() => (typeof window === "undefined" ? null : leerQr(ref)));
  const [error, setError] = useState<string | null>(null);
  const [venceEnlace, setVenceEnlace] = useState<Date | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [vuelve] = useState(vuelveDeTarjeta);
  /** Medio que la persona eligió en esta página; sin elegir, el del cobro vigente. */
  const [medio, setMedio] = useState<"qr" | "tarjeta" | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  /** Diferencia con el reloj del servidor; cero mientras no se conozca. */
  const [desfase, setDesfase] = useState(0);

  // Debe declararse antes del efecto de sondeo: los efectos corren en orden de declaración.
  useEffect(() => {
    const { token: t, legado } = tokenDeUbicacion(window.location.hash, window.location.search);
    token.current = t || tokenGuardado();
    // Un enlace anterior con ?t= se pasa al fragmento para que no vuelva a viajar al servidor. También se
    // repone el token si se recargó mientras el anti-bot lo tenía oculto: el enlace debe poder guardarse.
    if (legado || (!t && token.current)) {
      window.history.replaceState(null, "", `${window.location.pathname}#t=${encodeURIComponent(token.current)}`);
    }
  }, []);

  const cabeceras = useCallback((): HeadersInit => (token.current ? { [CABECERA_TOKEN_PEDIDO]: token.current } : {}), []);

  const consultar = useCallback(async () => {
    const r = await fetch(`/api/pedidos/${encodeURIComponent(ref)}/`, { cache: "no-store", headers: cabeceras() });
    const d = desfaseReloj(r.headers.get("date"), Date.now());
    setDesfase((anterior) => ajustarDesfase(anterior, d));
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? "No se pudo consultar el pedido");
    setResumen(j);
    setVenceEnlace(vencimientoDeToken(token.current));
    return j as Resumen;
  }, [ref, cabeceras]);

  useEffect(() => {
    let activo = true;
    let t: ReturnType<typeof setTimeout>;
    // Quien pagó con tarjeta no debe quedarse sin respuesta por una falla pasajera: se vuelve a consultar.
    let insistir = vuelve;
    let fallos = 0;
    const ciclo = async () => {
      if (vuelve && !token.current) return setError(SIN_ENLACE);
      try {
        const j = await consultar();
        if (activo && fallos) setError(null);
        fallos = 0;
        insistir ||= j.card === "current";
        if (activo && j.status === "pending_payment" && j.payment?.status !== "review") t = setTimeout(ciclo, 4000);
      } catch (e) {
        if (!activo) return;
        setError((e as Error).message);
        if (insistir) t = setTimeout(ciclo, Math.min(8000 * ++fallos, 60_000));
      }
    };
    ciclo();
    const reloj = setInterval(() => setAhora(Date.now()), 1000);
    return () => {
      activo = false;
      clearTimeout(t);
      clearInterval(reloj);
    };
  }, [ref, consultar, vuelve]);

  async function accion(ruta: "qr" | "tarjeta" | "simular-pago", extra: Record<string, string> = {}) {
    setOcupado(true);
    setError(null);
    try {
      const r = await fetch(`/api/pedidos/${encodeURIComponent(ref)}/${ruta}/`, { method: "POST", headers: { ...cabeceras(), ...extra } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Operación no disponible");
      if (ruta === "tarjeta") {
        // La dirección de retorno no lleva el token, y el QR anterior ya quedó anulado.
        guardarToken(token.current);
        try {
          sessionStorage.removeItem(claveQr(ref));
        } catch {
          // Sin almacenamiento no hay QR guardado que quitar.
        }
        window.location.assign(j.url);
        return;
      }
      if (ruta === "qr") {
        sessionStorage.setItem(claveQr(ref), JSON.stringify(j.qr));
        setQr(j.qr);
        setMedio(null);
      } else setResumen(j);
      await consultar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(false);
    }
  }

  if (error && !resumen) {
    return (
      <div className="py-16 text-center">
        <p role="alert">{error}</p>
        <Link href="/tienda/" className="boton mt-8">Volver a la tienda</Link>
      </div>
    );
  }
  if (!resumen) return <div className="mx-auto h-96 max-w-md animate-pulse bg-arena" aria-busy="true" />;

  const pagado = resumen.status === "paid";
  const restante = qr ? tiempoRestante(qr.expiresAt, ahora, desfase) : 0;
  const conTarjeta = resumen.card === "current";
  // Con la tarjeta elegida, un QR que siga en esta pestaña ya está anulado.
  const vencido = conTarjeta || !qr || restante === 0 || resumen.payment?.status === "expired" || resumen.payment?.status === "failed";

  return (
    <div className="grid gap-12 lg:grid-cols-[1fr_380px]">
      <section className="text-center">
        {pagado ? (
          <div role="status" className="mx-auto max-w-md border border-exito/30 bg-exito/5 p-10">
            <p className="text-[12px] uppercase tracking-[0.3em] text-exito">Pago confirmado</p>
            <h2 className="mt-3 text-[26px] text-tinta">¡Gracias, {resumen.customerName.split(" ")[0]}!</h2>
            <p className="mt-4">Recibimos el pago de su pedido <strong className="font-semibold text-tinta">{resumen.ref}</strong>. Le escribiremos para coordinar la entrega.</p>
            <Link href="/tienda/" className="boton mt-8">Seguir comprando</Link>
          </div>
        ) : resumen.status === "cancelled" ? (
          <p role="alert">Este pedido fue anulado. Si cree que es un error, contáctenos.</p>
        ) : resumen.payment?.status === "review" ? (
          <p role="alert" className="mx-auto max-w-md">
            Recibimos un pago de su pedido <strong className="font-semibold text-tinta">{resumen.ref}</strong> que está en revisión. No vuelva a pagar: le contactaremos.
          </p>
        ) : resumen.card && medio === "tarjeta" ? (
          <div className="mx-auto max-w-md">
            <h2 className="text-[22px] uppercase text-cafe">Pague con tarjeta</h2>
            <p className="mt-2 text-[13px]">
              Continuará en la página segura de Libélula para escribir los datos de su tarjeta. Este sitio no los recibe.
              {!vencido && " El código QR de este pedido dejará de servir."}
            </p>
            <BotonCobro key="tarjeta" accion="tarjeta" texto="Ir a pagar" enCurso="Preparando el pago…" ocupado={ocupado} cobrar={(extra) => accion("tarjeta", extra)} />
            <button type="button" className="mx-auto mt-5 block text-[13px] text-cafe underline" disabled={ocupado} onClick={() => setMedio(null)}>
              Volver
            </button>
            {error && <p role="alert" className="mt-4 text-terracota">{error}</p>}
          </div>
        ) : conTarjeta && medio === null ? (
          <div className="mx-auto max-w-md">
            <h2 className="text-[22px] uppercase text-cafe">Pago con tarjeta</h2>
            {resumen.payment?.status === "expired" ? (
              <p role="status" className="mt-4">El plazo para pagar con tarjeta venció. Elija cómo pagar este pedido.</p>
            ) : (
              <p role="status" className="mt-4">
                {vuelve ? "Estamos verificando su pago. Puede tardar unos minutos." : "Este pedido tiene un pago con tarjeta iniciado."} Si ya pagó, no vuelva a pagar: esta página se actualizará sola.
              </p>
            )}
            <button type="button" className="boton-solido mt-6" onClick={() => setMedio("tarjeta")}>Todavía no pagué: usar tarjeta</button>
            <button type="button" className="mx-auto mt-5 block text-[13px] text-cafe underline" onClick={() => setMedio("qr")}>
              Todavía no pagué: usar QR
            </button>
            {error && <p role="alert" className="mt-4 text-terracota">{error}</p>}
          </div>
        ) : (
          <div className="mx-auto max-w-md">
            <h2 className="text-[22px] uppercase text-cafe">Pague con QR</h2>
            <p className="mt-2 text-[13px]">Escanee el código desde la aplicación de su banco (QR interoperable). La confirmación es automática.</p>
            {resumen.card && vuelve && <p role="status" className="mt-2 text-[13px]">Si ya pagó con tarjeta, no vuelva a pagar: le escribiremos.</p>}
            {qr && !vencido ? (
              <>
                <div className="mx-auto mt-6 w-fit border border-linea bg-white p-4">
                  <Image src={qr.image} alt={`Código QR para pagar ${formatoBob(qr.amountBob)}`} width={280} height={280} unoptimized />
                </div>
                <p className="mt-5 text-[26px] text-tinta">{formatoBob(qr.amountBob)}</p>
                <p className="text-[12px]">Tipo de cambio aplicado: Bs {qr.rate.toFixed(2)} por USD{qr.rateDate ? ` (oficial del BCB vigente al ${fechaCorta(qr.rateDate)})` : ""}</p>
                <p className="mt-2 text-[13px]" aria-live="polite">
                  Vence en {Math.floor(restante / 60000)}:{String(Math.floor((restante % 60000) / 1000)).padStart(2, "0")}
                </p>
                <p className="mt-4 flex items-center justify-center gap-2 text-[13px]"><span className="inline-block h-2 w-2 animate-pulse rounded-full bg-cafe" /> Esperando el pago…</p>
              </>
            ) : (
              <div className="mt-6 border border-dashed border-linea p-8">
                <p>{qr && !conTarjeta ? "El código QR venció." : "Genere el código QR para pagar este pedido."}</p>
                <BotonCobro key="qr" accion="qr" texto="Generar nuevo QR" enCurso="Generando…" ocupado={ocupado} cobrar={(extra) => accion("qr", extra)} />
              </div>
            )}
            {qr?.simulated && !vencido && (
              <div className="mt-8 border border-terracota/40 bg-terracota/5 p-4 text-[12px]">
                <p><strong className="font-semibold">Entorno de pruebas:</strong> este QR es simulado y no cobra dinero.</p>
                <button type="button" className="boton mt-3" onClick={() => accion("simular-pago")} disabled={ocupado}>
                  Simular pago aprobado
                </button>
              </div>
            )}
            {resumen.card && (
              <button type="button" className="boton mt-8" disabled={ocupado} onClick={() => setMedio("tarjeta")}>Pagar con tarjeta</button>
            )}
            {error && <p role="alert" className="mt-4 text-terracota">{error}</p>}
          </div>
        )}
      </section>

      <aside className="h-fit bg-cafe-100/40 p-7">
        <h2 className="text-[18px] uppercase text-cafe">Pedido {resumen.ref}</h2>
        <ul className="mt-5 space-y-3 text-[13px]">
          {resumen.lines.map((l, i) => (
            <li key={i} className="flex justify-between gap-4">
              <span>{l.name} × {l.quantity}</span>
              <span className="text-tinta">{resumen.currency === "USD" ? formatoUsd(l.subtotal) : formatoBob(l.subtotal)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-5 flex justify-between border-t border-linea pt-4 text-[16px]">
          <span className="text-tinta">Total</span>
          <span className="text-cafe">{resumen.currency === "USD" ? formatoUsd(resumen.total) : formatoBob(resumen.total)}</span>
        </p>
        <p className="mt-4 text-[12px]">
          Guarde este enlace para consultar el estado de su pedido
          {venceEnlace ? ` hasta el ${venceEnlace.toLocaleDateString("es-BO", { day: "numeric", month: "long", year: "numeric" })}` : ""}.
        </p>
        <CopiarEnlace obtener={() => `${window.location.origin}${rutaPedido(ref, token.current)}`} />
      </aside>
    </div>
  );
}
