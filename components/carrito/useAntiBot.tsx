"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CABECERA_ANTI_BOT, type AccionAntiBot } from "@/lib/anti-bot";
import { ocultarTokenDePedido } from "@/lib/pedido-token";

interface Turnstile {
  render(el: HTMLElement, opciones: Record<string, unknown>): string | undefined;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const URL_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const ESPERA_CLAVE_MS = 5_000;
const ESPERA_SCRIPT_MS = 15_000;
let carga: Promise<Turnstile> | null = null;

/** Carga el script una sola vez por página; si falla o tarda demasiado, permite volver a intentarlo. */
function cargarTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  carga ??= new Promise<Turnstile>((resolver, rechazar) => {
    const s = document.createElement("script");
    const terminar = () => {
      clearTimeout(limite);
      s.onload = s.onerror = null;
      if (window.turnstile) return resolver(window.turnstile);
      carga = null;
      s.remove();
      rechazar(new Error("Turnstile no cargó"));
    };
    const limite = setTimeout(terminar, ESPERA_SCRIPT_MS);
    s.src = URL_SCRIPT;
    s.async = true;
    s.onload = s.onerror = terminar;
    document.head.appendChild(s);
  });
  return carga;
}

/**
 * Verificación anti-bot (Cloudflare Turnstile) para una acción de pago. Si el ambiente no la
 * tiene activa, no dibuja nada y `listo` es verdadero. El servidor decide siempre.
 */
export function useAntiBot(accion: AccionAntiBot) {
  // undefined: todavía no se sabe; null: apagado en este ambiente.
  const [siteKey, setSiteKey] = useState<string | null | undefined>(undefined);
  const [sinConsulta, setSinConsulta] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [montado, setMontado] = useState(false);
  const [fallo, setFallo] = useState(false);
  const [intento, setIntento] = useState(0);
  // Con estado y no con useRef: el contenedor puede aparecer después (carrito que se llena desde otra pestaña).
  const [caja, setCaja] = useState<HTMLDivElement | null>(null);
  const id = useRef<string | undefined>(undefined);

  useEffect(() => {
    let activo = true;
    const control = new AbortController();
    const limite = setTimeout(() => control.abort(), ESPERA_CLAVE_MS);
    fetch("/api/anti-bot/", { signal: control.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((j: { siteKey: string | null }) => {
        if (!activo) return;
        setSiteKey(j.siteKey);
        setSinConsulta(false);
      })
      .catch(() => activo && setSinConsulta(true))
      .finally(() => clearTimeout(limite));
    return () => {
      activo = false;
      clearTimeout(limite);
      control.abort();
    };
  }, [intento]);

  useEffect(() => {
    if (!siteKey || !caja) return;
    let activo = true;
    let restaurar: (() => void) | undefined;
    cargarTurnstile()
      .then((t) => {
        if (!activo) return;
        // Turnstile envía a Cloudflare la dirección completa de la página, con el fragmento.
        restaurar = ocultarTokenDePedido();
        id.current = t.render(caja, {
          sitekey: siteKey,
          action: accion,
          theme: "light",
          language: "es",
          // El tamaño flexible exige 300 px; en pantallas angostas se usa el compacto.
          size: caja.clientWidth >= 300 ? "flexible" : "compact",
          "response-field": false,
          callback: (valor: string) => {
            setToken(valor);
            setFallo(false);
          },
          "expired-callback": () => setToken(null),
          "timeout-callback": () => setToken(null),
          "error-callback": () => {
            setToken(null);
            setFallo(true);
            return true;
          },
        });
        setMontado(true);
      })
      .catch(() => activo && setFallo(true));
    return () => {
      activo = false;
      if (id.current) window.turnstile?.remove(id.current);
      id.current = undefined;
      restaurar?.();
      // Next conserva el estado de una página oculta: un token viejo no debe seguir habilitando el botón.
      setToken(null);
      setMontado(false);
      setFallo(false);
    };
  }, [siteKey, accion, caja, intento]);

  const reintentar = useCallback(() => setIntento((n) => n + 1), []);

  /** Cada token sirve una sola vez: tras un intento fallido hay que pedir otro. */
  const reiniciar = useCallback(() => {
    if (id.current) {
      setToken(null);
      window.turnstile?.reset(id.current);
    } else if (siteKey !== null) reintentar();
  }, [siteKey, reintentar]);

  const cabeceras: Record<string, string> = token ? { [CABECERA_ANTI_BOT]: token } : {};
  const desconocido = siteKey === undefined && sinConsulta;
  const control =
    siteKey || desconocido ? (
      <div className="mt-6">
        <div ref={setCaja} />
        {(fallo || desconocido) && (
          <p role="alert" className="mt-2 text-[13px] text-terracota">
            No se pudo cargar la verificación de seguridad. Revise su conexión o desactive el bloqueador de anuncios.{" "}
            <button type="button" onClick={reintentar} className="underline">Reintentar</button>
          </p>
        )}
        {siteKey && !montado && !fallo && <p role="status" className="text-[13px]">Cargando la verificación de seguridad…</p>}
      </div>
    ) : null;

  // Si no se pudo saber si está activo, se permite enviar: decide el servidor.
  return { listo: siteKey === null || desconocido || token !== null, cabeceras, control, reiniciar };
}
