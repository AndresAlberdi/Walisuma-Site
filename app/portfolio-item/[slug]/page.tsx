import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Heroe } from "@/components/Bloques";
import { MATERIALES } from "@/lib/content/sitio";

/** Contenido editorial fijo: las tres fichas se prerenderizan en la compilación. */
export function generateStaticParams() {
  return MATERIALES.map((m) => ({ slug: m.slug }));
}

export async function generateMetadata({ params }: PageProps<"/portfolio-item/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const m = MATERIALES.find((x) => x.slug === slug);
  return m
    ? { title: `Materiales: ${m.nombre}`, description: m.resumen, alternates: { canonical: `/portfolio-item/${m.slug}/` } }
    : { title: "Material no encontrado" };
}

export default async function Material({ params }: PageProps<"/portfolio-item/[slug]">) {
  const { slug } = await params;
  const m = MATERIALES.find((x) => x.slug === slug);
  if (!m) notFound();
  return (
    <>
      <Heroe imagen="/media/sitio/banner-materiales.jpg" titulo={m.nombre} />
      <nav aria-label="Materiales" className="contenedor flex gap-6 pt-10 text-[11px] uppercase tracking-[0.15em]">
        {MATERIALES.map((x) => (
          <Link key={x.slug} href={`/portfolio-item/${x.slug}/`} aria-current={x.slug === m.slug ? "page" : undefined} className={x.slug === m.slug ? "text-cafe underline underline-offset-4" : "hover:text-cafe"}>
            {x.nombre}
          </Link>
        ))}
      </nav>
      {m.secciones.map(({ material, cuidados }, i) => (
        <div key={material.titulo}>
          <section className={`contenedor grid items-center gap-10 py-14 md:grid-cols-2 ${i % 2 ? "md:[&>*:first-child]:order-2" : ""}`}>
            {material.imagen && (
              <div className="relative aspect-[4/3] w-full overflow-hidden bg-arena">
                <Image src={material.imagen} alt={material.titulo} fill sizes="(min-width:768px) 50vw, 100vw" className="object-cover" />
              </div>
            )}
            <div className={material.imagen ? "" : "md:col-span-2"}>
              <h2 className="text-[30px] uppercase text-cafe">{material.titulo}</h2>
              <div className="mt-5 space-y-4 text-[14px]">
                {material.parrafos.map((t) => (
                  <p key={t}>{t}</p>
                ))}
              </div>
            </div>
          </section>
          {cuidados && (
            <section id="cuidados" className="bg-cafe-100/50 py-16">
              <div className="contenedor">
                <h2 className="text-center text-[30px] uppercase text-cafe">{cuidados.titulo}</h2>
                <p className="text-center text-[13px] uppercase tracking-[0.25em]">{cuidados.subtitulo}</p>
                <dl className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
                  {cuidados.items.map((c) => (
                    <div key={c.titulo}>
                      <dt className="text-[13px] font-semibold uppercase tracking-widest text-tinta">{c.titulo}</dt>
                      <dd className="mt-3 text-[13px]">{c.texto}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>
          )}
        </div>
      ))}
    </>
  );
}
