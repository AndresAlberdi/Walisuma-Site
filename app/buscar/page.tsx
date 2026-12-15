import type { Metadata } from "next";
import { Suspense } from "react";
import { BajoCabecera, EsqueletoGrilla, GrillaProductos } from "@/components/Bloques";
import { obtenerCatalogo } from "@/lib/commerce";
import { buscarProductos } from "@/lib/commerce/catalog";

export const metadata: Metadata = { title: "Buscar", robots: { index: false } };

async function Resultados({ searchParams }: { searchParams: PageProps<"/buscar">["searchParams"] }) {
  const q = String((await searchParams).q ?? "").slice(0, 80).trim();
  const productos = q ? buscarProductos(await obtenerCatalogo(), q) : [];
  return (
    <>
      <form action="/buscar/" role="search" className="mx-auto flex max-w-xl gap-3">
        <label htmlFor="q" className="sr-only">Buscar productos</label>
        <input id="q" name="q" defaultValue={q} placeholder="¿Qué estás buscando?" className="campo text-[17px]" autoFocus />
        <button type="submit" className="boton">Buscar</button>
      </form>
      <div className="mt-14">
        {q ? (
          <>
            <p className="mb-8 text-center" role="status">
              {productos.length} resultado{productos.length === 1 ? "" : "s"} para «{q}»
            </p>
            <GrillaProductos productos={productos} vacio="No encontramos productos con esos términos." />
          </>
        ) : null}
      </div>
    </>
  );
}

export default function Buscar({ searchParams }: PageProps<"/buscar">) {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-16">
        <h1 className="titulo-seccion mb-10">Buscar</h1>
        <Suspense fallback={<EsqueletoGrilla n={4} />}>
          <Resultados searchParams={searchParams} />
        </Suspense>
      </section>
    </>
  );
}
