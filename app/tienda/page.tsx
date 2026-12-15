import type { Metadata } from "next";
import { Suspense } from "react";
import { EsqueletoCategorias, EsqueletoGrilla, GrillaProductos, Heroe, TarjetaCategoria } from "@/components/Bloques";
import { obtenerCatalogo } from "@/lib/commerce";
import { categoriasRaiz } from "@/lib/commerce/catalog";

export const metadata: Metadata = {
  title: "Tienda",
  description: "Bufandas y chales, carteras, joyería, cosmética natural, hogar y moda en fibras nobles bolivianas.",
  alternates: { canonical: "/tienda/" },
};

async function Categorias() {
  const c = await obtenerCatalogo();
  return (
    <div className="grid grid-cols-2 gap-5 lg:grid-cols-3">
      {categoriasRaiz(c).map((cat) => (
        <TarjetaCategoria key={cat.slug} c={cat} />
      ))}
    </div>
  );
}

async function Todos() {
  const c = await obtenerCatalogo();
  return <GrillaProductos productos={c.products} />;
}

export default function Tienda() {
  return (
    <>
      <Heroe imagen="/media/sitio/banner-tienda.jpg" titulo="Tienda" />
      <section className="contenedor py-14">
        <h2 className="mb-6 text-[30px] text-tinta">Categorías</h2>
        <Suspense fallback={<EsqueletoCategorias />}>
          <Categorias />
        </Suspense>
      </section>
      <section className="contenedor pb-20">
        <h2 className="mb-8 text-[30px] text-tinta">Todos los productos</h2>
        <Suspense fallback={<EsqueletoGrilla />}>
          <Todos />
        </Suspense>
      </section>
    </>
  );
}
