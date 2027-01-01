import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { FormularioContacto } from "@/components/FormularioContacto";
import { IconoCorreo, IconoTelefono } from "@/components/Iconos";
import { Slider } from "@/components/Slider";
import { obtenerCatalogo } from "@/lib/commerce";
import { categoriasRaiz } from "@/lib/commerce/catalog";
import { CONTACTO, INICIO, SLIDES } from "@/lib/content/sitio";

export const metadata: Metadata = { alternates: { canonical: "/" } };

async function CarruselCategorias() {
  const categorias = categoriasRaiz(await obtenerCatalogo());
  return (
    <ul className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 [scrollbar-width:thin]">
      {categorias.map((c) => (
        <li key={c.slug} className="w-[70%] shrink-0 snap-start sm:w-[40%] lg:w-[calc(25%-12px)]">
          <Link href={`/product-category/${c.slug}/`} className="group block">
            <div className="relative aspect-square overflow-hidden bg-arena">
              {c.image && <Image src={c.image} alt="" fill sizes="(min-width:1024px) 25vw, 70vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />}
            </div>
            <h3 className="bg-arena py-3 text-center text-[12px] font-bold uppercase tracking-wide text-tinta">{c.name}</h3>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Banda({ imagen, titulo, subtitulo }: { imagen: string; titulo: string; subtitulo: string }) {
  return (
    <section className="relative flex h-[420px] items-center justify-center overflow-hidden text-center md:h-[520px]">
      <Image src={imagen} alt="" fill sizes="100vw" className="object-cover" />
      <div className="absolute inset-0 bg-black/30" />
      <div className="relative px-5">
        <h2 className="text-[34px] uppercase text-white md:text-[48px]">{titulo}</h2>
        <p className="mt-3 text-[12px] uppercase tracking-[0.6em] text-white/90">{subtitulo}</p>
      </div>
    </section>
  );
}

export default function Inicio() {
  return (
    <>
      <Slider slides={SLIDES} />

      <section className="contenedor grid items-center gap-10 py-20 md:grid-cols-2 md:py-28">
        <div className="text-center md:text-right">
          <Image src="/media/sitio/logo-oscuro.png" alt="Walisuma" width={300} height={88} className="mx-auto h-auto w-[230px] md:ml-auto md:mr-0" />
          <p className="mx-auto mt-6 max-w-sm md:ml-auto md:mr-0">{INICIO.intro}</p>
        </div>
        <div className="relative mx-auto aspect-square w-full max-w-[520px]">
          <Image src="/media/sitio/inicio-tejedor.jpg" alt="Tejedor boliviano trabajando en un telar" fill sizes="(min-width:768px) 50vw, 100vw" className="object-cover" />
        </div>
      </section>

      <section className="contenedor pb-20">
        <h2 className="titulo-seccion mb-10">Nuestros productos</h2>
        <Suspense fallback={<div className="h-[340px] animate-pulse bg-arena" aria-busy="true" />}>
          <CarruselCategorias />
        </Suspense>
      </section>

      <section className="contenedor grid items-center gap-10 py-16 md:grid-cols-2">
        <div className="relative mx-auto aspect-square w-full max-w-[520px]">
          <Image src="/media/sitio/inicio-casi-un-tesoro.jpg" alt="Modelo con prenda Walisuma en el salar" fill sizes="(min-width:768px) 50vw, 100vw" className="object-cover" />
        </div>
        <div className="max-w-sm">
          <h2 className="text-[26px] uppercase text-cafe">{INICIO.tesoro.titulo}</h2>
          <p className="mt-4">{INICIO.tesoro.texto}</p>
          <Link href="/tienda/" className="boton mt-8">Ver la tienda</Link>
        </div>
      </section>

      <Banda imagen="/media/sitio/inicio-ruta.jpg" titulo={INICIO.ruta.titulo} subtitulo={INICIO.ruta.subtitulo} />

      <section className="contenedor grid gap-14 py-20 md:grid-cols-2">
        <div>
          <h2 className="text-center text-[26px] uppercase leading-tight text-cafe md:text-[30px]">{INICIO.productores.titulo}</h2>
          <p className="mt-6 text-[13px]">{INICIO.productores.texto}</p>
          <ul className="mt-6 space-y-2 text-[13px] text-tinta">
            <li className="flex items-center gap-3"><IconoTelefono /> <a href={`tel:+591${CONTACTO.telefonos[1]}`}>{CONTACTO.telefonos[1]}</a></li>
            <li className="flex items-center gap-3"><IconoCorreo /> <a href={`mailto:${CONTACTO.correoProductores}`}>{CONTACTO.correoProductores}</a></li>
          </ul>
        </div>
        <FormularioContacto asunto="Productor interesado en la oferta de Walisuma" />
      </section>

      <Banda imagen="/media/sitio/inicio-atmosfera.jpg" titulo={INICIO.atmosfera.titulo} subtitulo={INICIO.atmosfera.subtitulo} />
    </>
  );
}
