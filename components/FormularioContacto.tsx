"use client";

import Link from "next/link";
import { useState } from "react";

type Estado = { tipo: "inicial" } | { tipo: "enviando" } | { tipo: "ok" } | { tipo: "error"; mensaje: string };

export function FormularioContacto({ asunto, boton = "Enviar" }: { asunto: string; boton?: string }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "inicial" });

  async function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const datos = Object.fromEntries(new FormData(form));
    setEstado({ tipo: "enviando" });
    try {
      const r = await fetch("/api/contacto/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...datos, subject: asunto }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "No se pudo enviar el mensaje.");
      form.reset();
      setEstado({ tipo: "ok" });
    } catch (err) {
      setEstado({ tipo: "error", mensaje: (err as Error).message });
    }
  }

  if (estado.tipo === "ok") {
    return (
      <p role="status" className="border border-cafe-100 bg-cafe-100/40 p-6 text-tinta">
        Gracias por escribirnos. Te responderemos a la brevedad.
      </p>
    );
  }

  return (
    <form onSubmit={enviar} className="space-y-7" noValidate={false}>
      <label className="block">
        <span className="etiqueta">Nombre (requerido)</span>
        <input name="name" required minLength={3} maxLength={120} autoComplete="name" className="campo" />
      </label>
      <label className="block">
        <span className="etiqueta">Correo electrónico (requerido)</span>
        <input name="email" type="email" required maxLength={160} autoComplete="email" className="campo" />
      </label>
      <label className="block">
        <span className="etiqueta">Teléfono</span>
        <input name="phone" type="tel" maxLength={30} autoComplete="tel" className="campo" />
      </label>
      <label className="block">
        <span className="etiqueta">Mensaje</span>
        <textarea name="message" required minLength={10} maxLength={2000} rows={5} className="campo resize-y" />
      </label>
      {/* Campo trampa contra bots: invisible para personas. */}
      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      {estado.tipo === "error" && (
        <p role="alert" className="text-terracota">
          {estado.mensaje}
        </p>
      )}
      <p className="text-[13px] font-normal text-texto">
        Usaremos sus datos solo para atender su mensaje. Más información en nuestra{" "}
        <Link href="/politica-de-privacidad/" className="underline hover:text-cafe">política de privacidad</Link>.
      </p>
      <button type="submit" className="boton" disabled={estado.tipo === "enviando"}>
        {estado.tipo === "enviando" ? "Enviando…" : boton}
      </button>
    </form>
  );
}
