"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CABECERA_ANTI_BOT, type AccionAntiBot } from "@/lib/anti-bot";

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
let carga: Promise<Turnstile> | null = null;

/** Carga el script una sola vez por página; si falla, permite volver a intentarlo. */
function cargarTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  carga ??= new Promise<Turnstile>((resolver, rechazar) => {
    const s = document.createElement("script");
    const fallar = () => {
      carga = null;
      s.remove();
      rechazar(new Error("Turnstile no cargó"));
    };
    s.src = URL_SCRIPT;
    s.async = true;
    s.onload = () => (window.turnstile ? resolver(window.turnstile) : fallar());
    s.onerror = fallar;
    document.head.appendChild(s);
  });
  return carga;
}

/**
 * Verificación anti-bot (Cloudflare Turnstile) para una acción de pago. Si el ambiente no la
 * tiene activa, no dibuja nada y `listo` es verdadero. El servidor decide siempre.
 */
export function useAntiBot(accion: AccionAntiBot) {
  // undefined: consultando; null: apagado (o no se pudo consultar: entonces decide el servidor).
  const [siteKey, setSiteKey] = useState<string | null | undefined>(undefined);
  const [token, setToken] = useState<string | null>(null);
  const [fallo, setFallo] = useState(false);
  const caja = useRef<HTMLDivElement>(null);
  const id = useRef<string | undefined>(undefined);

  useEffect(() => {
    const control = new AbortController();
    fetch("/api/anti-bot/", { signal: control.signal })
      .then((r) => (r.ok ? r.json() : { siteKey: null }))
      .then((j: { siteKey: string | null }) => setSiteKey(j.siteKey))
      .catch((e: Error) => {
        if (e.name !== "AbortError") setSiteKey(null);
      });
    return () => control.abort();
  }, []);

  useEffect(() => {
    if (!siteKey) return;
    let activo = true;
    cargarTurnstile()
      .then((t) => {
        if (!activo || !caja.current) return;
        id.current = t.render(caja.current, {
          sitekey: siteKey,
          action: accion,
          theme: "light",
          language: "es",
          // El tamaño flexible exige 300 px; en pantallas angostas se usa el compacto.
          size: caja.current.clientWidth >= 300 ? "flexible" : "compact",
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
      })
      .catch(() => activo && setFallo(true));
    return () => {
      activo = false;
      if (id.current) window.turnstile?.remove(id.current);
      id.current = undefined;
    };
  }, [siteKey, accion]);

  /** Cada token sirve una sola vez: tras un intento fallido hay que pedir otro. */
  const reiniciar = useCallback(() => {
    if (!id.current) return;
    setToken(null);
    window.turnstile?.reset(id.current);
  }, []);

  const cabeceras: Record<string, string> = token ? { [CABECERA_ANTI_BOT]: token } : {};
  const control = siteKey ? (
    <div className="mt-6">
      <div ref={caja} />
      {fallo && (
        <p role="alert" className="mt-2 text-[13px] text-terracota">
          No se pudo cargar la verificación de seguridad. Revise su conexión o desactive el bloqueador de anuncios y recargue la página.
        </p>
      )}
    </div>
  ) : null;

  return { listo: siteKey === null || token !== null, cabeceras, control, reiniciar };
}
