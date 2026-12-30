import type { Metadata } from "next";
import Image from "next/image";
import { Heroe } from "@/components/Bloques";
import { FormularioContacto } from "@/components/FormularioContacto";
import { IconoCorreo, IconoReloj, IconoTelefono, IconoUbicacion, IconoWhatsapp } from "@/components/Iconos";
import { RedesSociales } from "@/components/Redes";
import { enlaceWhatsapp } from "@/lib/redes";
import { CONTACTO } from "@/lib/content/sitio";

export const metadata: Metadata = {
  title: "Contáctenos",
  description: "Visítanos en Calle Claudio Aliaga 1231, San Miguel, La Paz. Lun.–Vier. 10:00–20:00 y Sáb. 10:30–19:00.",
  alternates: { canonical: "/contactenos/" },
};

export default function Contacto() {
  return (
    <>
      <Heroe imagen="/media/sitio/banner-contacto.jpg" titulo="Contáctenos" />
      <section className="contenedor grid gap-14 py-16 md:grid-cols-2">
        <div>
          <Image src="/media/sitio/logo-oscuro.png" alt="Walisuma" width={300} height={88} className="h-auto w-[200px]" />
          <ul className="mt-8 space-y-4 text-[14px] text-tinta">
            <li className="flex gap-3"><IconoUbicacion className="mt-1 h-4 w-4 shrink-0" /> {CONTACTO.direccion}, {CONTACTO.ciudad}</li>
            <li className="flex gap-3"><IconoTelefono className="mt-1 h-4 w-4 shrink-0" />
              <span>{CONTACTO.telefonos.map((t, i) => (<span key={t}>{i > 0 && " · "}<a href={`tel:+591${t.replace(/\s/g, "")}`} className="hover:text-cafe">{t}</a></span>))}</span>
            </li>
            <li className="flex gap-3"><IconoWhatsapp className="mt-1 h-4 w-4 shrink-0" /> <a href={enlaceWhatsapp()} target="_blank" rel="noopener noreferrer" className="hover:text-cafe">WhatsApp (asistente de atención)<span className="sr-only"> (se abre en una pestaña nueva)</span></a></li>
            <li className="flex gap-3"><IconoCorreo className="mt-1 h-4 w-4 shrink-0" /> <a href={`mailto:${CONTACTO.correoProductores}`} className="hover:text-cafe">{CONTACTO.correoProductores}</a></li>
            <li className="flex gap-3"><IconoReloj className="mt-1 h-4 w-4 shrink-0" /> <span>Horarios de atención: {CONTACTO.horarios.join(" · ")}</span></li>
          </ul>
          <RedesSociales className="-ml-3 mt-6 text-cafe" />
          <div className="relative mt-10 aspect-[4/3] w-full overflow-hidden">
            <Image src="/media/sitio/contacto-foto.jpg" alt="Tienda Walisuma" fill sizes="(min-width:768px) 50vw, 100vw" className="object-cover" />
          </div>
        </div>
        <div>
          <h2 className="text-[26px] uppercase text-cafe">Escríbenos</h2>
          <p className="mb-8 mt-3 text-[14px]">Consultas sobre productos, pedidos, envíos o ventas corporativas.</p>
          <FormularioContacto asunto="Consulta desde la página de contacto" />
        </div>
      </section>
    </>
  );
}
