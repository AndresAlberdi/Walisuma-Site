import type { Metadata } from "next";
import Link from "next/link";
import { BajoCabecera } from "@/components/Bloques";
import { CONTACTO, PRIVACIDAD } from "@/lib/content/sitio";

export const metadata: Metadata = {
  title: "Política de privacidad",
  description: "Cómo Walisuma recopila, usa y protege sus datos personales, y cómo solicitar su eliminación.",
  alternates: { canonical: "/politica-de-privacidad/" },
};

const fecha = (iso: string) =>
  new Intl.DateTimeFormat("es-BO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

export default function Privacidad() {
  const responsable = CONTACTO.razonSocial || "Walisuma";
  return (
    <>
      <BajoCabecera />
      <article className="contenedor max-w-3xl py-16 text-[14px]">
        <h1 className="titulo-seccion">{PRIVACIDAD.titulo}</h1>
        <p className="mt-4 text-texto">Última actualización: {fecha(PRIVACIDAD.actualizada)}</p>
        <section className="mt-10">
          <h2 className="text-[20px] text-cafe">Quién es responsable de sus datos</h2>
          <p className="mt-3">
            {responsable}
            {CONTACTO.nit && <>, NIT {CONTACTO.nit}</>}, con domicilio en {CONTACTO.direccion}, {CONTACTO.ciudad}, es
            responsable del tratamiento de los datos personales que usted nos entrega en walisuma.bo y en nuestros canales de
            atención.
          </p>
        </section>
        {PRIVACIDAD.secciones.map((s) => (
          <section key={s.titulo} className="mt-10">
            <h2 className="text-[20px] text-cafe">{s.titulo}</h2>
            <div className="mt-3 space-y-4">
              {s.parrafos.map((t) => (
                <p key={t}>{t}</p>
              ))}
            </div>
          </section>
        ))}
        <section className="mt-10">
          <h2 className="text-[20px] text-cafe">Contacto</h2>
          <p className="mt-3">
            Para cualquier consulta sobre sus datos o para ejercer sus derechos, escríbanos{" "}
            {CONTACTO.correoPrivacidad ? (
              <>
                a <a href={`mailto:${CONTACTO.correoPrivacidad}`} className="underline hover:text-cafe">{CONTACTO.correoPrivacidad}</a>
              </>
            ) : (
              <>
                desde nuestra <Link href="/contactenos/" className="underline hover:text-cafe">página de contacto</Link>
              </>
            )}{" "}
            o llámenos al {CONTACTO.telefonos.join(" o al ")}.
          </p>
        </section>
      </article>
    </>
  );
}
