import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EsqueletoGrilla, GrillaProductos, Heroe, Migas } from "@/components/Bloques";
import { obtenerCatalogo } from "@/lib/commerce";
import { categoriaPorSlug, productosDeCategoria, subcategorias } from "@/lib/commerce/catalog";

export async function generateMetadata({ params }: PageProps<"/product-category/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const cat = categoriaPorSlug(await obtenerCatalogo(), slug);
  if (!cat) return { title: "Categoría no encontrada", robots: { index: false } };
  return {
    title: cat.name.charAt(0) + cat.name.slice(1).toLowerCase(),
    description: `${cat.name}: productos bolivianos hechos a mano en Walisuma.`,
    alternates: { canonical: `/product-category/${cat.slug}/` },
  };
}

async function Contenido({ params }: { params: PageProps<"/product-category/[slug]">["params"] }) {
  const { slug } = await params;
  const catalogo = await obtenerCatalogo();
  const cat = categoriaPorSlug(catalogo, slug);
  if (!cat) notFound();
  const padre = cat.parentSlug ? categoriaPorSlug(catalogo, cat.parentSlug) : null;
  const hijas = subcategorias(catalogo, cat.slug);
  return (
    <>
      <Heroe imagen={cat.image ?? "/media/sitio/banner-tienda.jpg"} titulo={cat.name} />
      <section className="contenedor py-12">
        <Migas
          items={[
            { href: "/tienda/", etiqueta: "Tienda" },
            ...(padre ? [{ href: `/product-category/${padre.slug}/`, etiqueta: padre.name }] : []),
            { etiqueta: cat.name },
          ]}
        />
        {hijas.length > 0 && (
          <ul className="mt-6 flex flex-wrap gap-3">
            {hijas.map((h) => (
              <li key={h.slug}>
                <Link href={`/product-category/${h.slug}/`} className="inline-block border border-linea px-4 py-2 text-[11px] uppercase tracking-widest hover:border-cafe hover:text-cafe">
                  {h.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-10">
          <GrillaProductos productos={productosDeCategoria(catalogo, cat.slug)} />
        </div>
      </section>
    </>
  );
}

export default function PaginaCategoria({ params }: PageProps<"/product-category/[slug]">) {
  return (
    <Suspense
      fallback={
        <>
          <div data-heroe className="h-[300px] animate-pulse bg-cafe md:h-[420px]" />
          <div className="contenedor py-12">
            <EsqueletoGrilla />
          </div>
        </>
      }
    >
      <Contenido params={params} />
    </Suspense>
  );
}
