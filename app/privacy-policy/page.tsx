import type { Metadata } from "next";
import { BajoCabecera } from "@/components/Bloques";
import { POLITICA } from "@/lib/content/sitio";

export const metadata: Metadata = {
  title: "Política de cambios y devoluciones",
  alternates: { canonical: "/privacy-policy/" },
};

export default function Politica() {
  const plazo = POLITICA.plazoDias ? `los ${POLITICA.plazoDias} días` : "el plazo que Walisuma le indique al confirmar su pedido";
  return (
    <>
      <BajoCabecera />
      <article className="contenedor max-w-3xl py-16 text-[14px]">
        <h1 className="titulo-seccion">{POLITICA.titulo}</h1>
        <div className="mt-10 space-y-4">
          {POLITICA.parrafosIntro(plazo).map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
        {POLITICA.secciones.map((s) => (
          <section key={s.titulo} className="mt-10">
            <h2 className="text-[20px] text-cafe">{s.titulo}</h2>
            <p className="mt-3">{s.texto}</p>
          </section>
        ))}
        <section className="mt-10">
          <h2 className="text-[20px] text-cafe">Procedimiento para la devolución</h2>
          <div className="mt-3 space-y-4">
            {POLITICA.procedimiento.map((t) => (
              <p key={t}>{t}</p>
            ))}
          </div>
        </section>
      </article>
    </>
  );
}
