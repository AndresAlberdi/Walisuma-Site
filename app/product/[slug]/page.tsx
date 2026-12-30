import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BajoCabecera, EsqueletoGrilla, GrillaProductos, Migas } from "@/components/Bloques";
import { FichaProducto } from "@/components/producto/FichaProducto";
import { BotonWhatsapp } from "@/components/Redes";
import { obtenerCatalogo, tasaCacheada } from "@/lib/commerce";
import { categoriaPorSlug, productoPorSlug, productosRelacionados } from "@/lib/commerce/catalog";
import { mensajeProducto } from "@/lib/redes";

const textoPlano = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export async function generateMetadata({ params }: PageProps<"/product/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const p = productoPorSlug(await obtenerCatalogo(), slug);
  if (!p) return { title: "Producto no encontrado", robots: { index: false } };
  const descripcion = textoPlano(p.shortDescription) || `${p.name} — producto boliviano hecho a mano.`;
  return {
    title: p.name,
    description: descripcion.slice(0, 160),
    alternates: { canonical: `/product/${p.slug}/` },
    openGraph: { title: p.name, description: descripcion.slice(0, 160), images: p.images.slice(0, 1).map((i) => ({ url: i.src })) },
  };
}

async function Contenido({ params }: { params: PageProps<"/product/[slug]">["params"] }) {
  const { slug } = await params;
  const catalogo = await obtenerCatalogo();
  const p = productoPorSlug(catalogo, slug);
  if (!p) notFound();
  const tasa = await tasaCacheada().catch(() => null);
  const cat = p.categorySlugs[0] ? categoriaPorSlug(catalogo, p.categorySlugs[0]) : null;
  const relacionados = productosRelacionados(catalogo, p);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    image: p.images.map((i) => `https://walisuma.bo${i.src}`),
    description: textoPlano(p.shortDescription),
    sku: p.sku || undefined,
    brand: { "@type": "Brand", name: "Walisuma" },
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "USD",
      lowPrice: p.price,
      highPrice: p.priceMax,
      availability: p.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    },
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <Migas items={[{ href: "/tienda/", etiqueta: "Tienda" }, ...(cat ? [{ href: `/product-category/${cat.slug}/`, etiqueta: cat.name }] : []), { etiqueta: p.name }]} />
      <div className="mt-8">
        <FichaProducto p={p} tasa={tasa && !tasa.stale ? tasa.usdToBob : null} />
      </div>
      <BotonWhatsapp producto mensaje={mensajeProducto(p.name, p.slug)} />
      {relacionados.length > 0 && (
        <section className="mt-24">
          <h2 className="titulo-seccion mb-10">También te puede gustar</h2>
          <GrillaProductos productos={relacionados} />
        </section>
      )}
    </>
  );
}

export default function PaginaProducto({ params }: PageProps<"/product/[slug]">) {
  return (
    <>
      <BajoCabecera />
      <div className="contenedor py-10 md:py-14">
        <Suspense
          fallback={
            <div className="grid animate-pulse gap-10 lg:grid-cols-2" aria-busy="true">
              <div className="aspect-[4/5] bg-arena" />
              <div className="space-y-4">
                <div className="h-8 w-2/3 bg-arena" />
                <div className="h-4 w-1/2 bg-arena" />
                <div className="h-6 w-1/4 bg-arena" />
                <EsqueletoGrilla n={0} />
              </div>
            </div>
          }
        >
          <Contenido params={params} />
        </Suspense>
      </div>
    </>
  );
}
