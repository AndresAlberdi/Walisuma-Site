import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Heroe } from "@/components/Bloques";
import { MATERIALES } from "@/lib/content/sitio";

export const metadata: Metadata = {
  title: "Materiales",
  description: "Camélidos, cueros, bolivianita, peltre y fieltro: los materiales nobles de Walisuma y cómo cuidarlos.",
  alternates: { canonical: "/materiales/" },
};

export default function Materiales() {
  return (
    <>
      <Heroe imagen="/media/sitio/banner-materiales.jpg" titulo="Materiales" />
      <section className="contenedor grid gap-6 py-16 md:grid-cols-3">
        {MATERIALES.map((m) => (
          <Link key={m.slug} href={`/portfolio-item/${m.slug}/`} className="group relative block aspect-[3/4] overflow-hidden bg-cafe">
            <Image src={m.portada} alt="" fill sizes="(min-width:768px) 33vw, 100vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-7 text-white">
              <h2 className="text-[26px] uppercase text-white">{m.nombre}</h2>
              <p className="mt-1 text-[13px] text-white/85">{m.resumen}</p>
            </div>
          </Link>
        ))}
      </section>
    </>
  );
}
