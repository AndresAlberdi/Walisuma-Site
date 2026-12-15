import type { Metadata } from "next";
import Image from "next/image";
import { Heroe } from "@/components/Bloques";
import { NOSOTROS } from "@/lib/content/sitio";

export const metadata: Metadata = {
  title: "Nosotros",
  description: "Walisuma, «lo mejor de lo mejor» en aymara: más de 70 organizaciones productivas y 3.000 productores de toda Bolivia.",
  alternates: { canonical: "/nosotros/" },
};

export default function Nosotros() {
  return (
    <>
      <Heroe imagen="/media/sitio/banner-nosotros.jpg" titulo="Nosotros" />
      <section className="contenedor max-w-3xl py-16 text-center">
        <Image src="/media/sitio/logo-oscuro.png" alt="Walisuma" width={300} height={88} className="mx-auto h-auto w-[220px]" />
        <h2 className="titulo-seccion mt-8">Quiénes somos y en qué creemos</h2>
        <div className="mt-8 space-y-3 text-[14px]">
          {NOSOTROS.creemos.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
      </section>
      <div className="contenedor">
        <div className="relative aspect-[2.1/1] w-full overflow-hidden">
          <Image src="/media/sitio/nosotros-telar.jpg" alt="Tejedora boliviana trabajando en un telar de pedal" fill sizes="(min-width:1200px) 1200px, 100vw" className="object-cover" />
        </div>
      </div>
      <section className="contenedor py-16">
        <h2 className="text-[30px] uppercase text-cafe">Historia</h2>
        <div className="mt-6 space-y-4 text-[14px]">
          {NOSOTROS.historia.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
      </section>
      <section className="contenedor grid items-center gap-10 pb-20 md:grid-cols-2">
        <div>
          <h2 className="text-[30px] uppercase text-cafe">Alma boliviana</h2>
          <p className="mt-6 text-[14px]">{NOSOTROS.alma}</p>
        </div>
        <div className="relative aspect-[4/3] w-full overflow-hidden">
          <Image src="/media/sitio/nosotros-alma-boliviana.jpg" alt="Paisaje y cultura boliviana" fill sizes="(min-width:768px) 50vw, 100vw" className="object-cover" />
        </div>
      </section>
    </>
  );
}
