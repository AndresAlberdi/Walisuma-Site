import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { BajoCabecera } from "@/components/Bloques";
import { NOTICIAS } from "@/lib/content/sitio";

export const metadata: Metadata = { title: "Noticias", alternates: { canonical: "/noticias/" } };

export default function Noticias() {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-16">
        <h1 className="titulo-seccion mb-12">Noticias</h1>
        <div className="grid gap-10 md:grid-cols-3">
          {NOTICIAS.map((n) => (
            <article key={n.slug}>
              <Link href={n.enlace} className="group block">
                <div className="relative aspect-square overflow-hidden bg-arena">
                  <Image src={n.imagen} alt="" fill sizes="(min-width:768px) 33vw, 100vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />
                </div>
                <time dateTime={n.fecha} className="mt-4 block text-[12px] uppercase tracking-widest">
                  {new Date(`${n.fecha}T12:00:00Z`).toLocaleDateString("es-BO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
                </time>
                <h2 className="mt-2 text-[20px] text-tinta">{n.titulo}</h2>
                <p className="mt-2 text-[14px]">{n.resumen}</p>
              </Link>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
