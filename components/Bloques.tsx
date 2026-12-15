import Image from "next/image";
import Link from "next/link";
import type { Category, Product } from "@/lib/commerce/types";
import { formatoRangoUsd } from "@/lib/currency";

/** Héroe de página: imagen a todo el ancho con el título en versalitas abajo a la izquierda. */
export function Heroe({ imagen, titulo, alto = "h-[300px] md:h-[420px]" }: { imagen: string; titulo: string; alto?: string }) {
  return (
    <section data-heroe className={`relative ${alto} w-full overflow-hidden bg-cafe`}>
      <Image src={imagen} alt="" fill priority sizes="100vw" className="object-cover" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-black/10 to-black/30" />
      <div className="contenedor relative flex h-full items-end pb-10 md:pb-14">
        <h1 className="text-[34px] uppercase tracking-wide text-white md:text-[44px]">{titulo}</h1>
      </div>
    </section>
  );
}

/** Espaciador para páginas sin héroe (la cabecera es fija). */
export const BajoCabecera = () => <div className="h-[76px]" aria-hidden="true" />;

export function TarjetaProducto({ p, prioridad = false }: { p: Product; prioridad?: boolean }) {
  const img = p.images[0];
  return (
    <article className="group">
      <Link href={`/product/${p.slug}/`} className="block">
        <div className="relative aspect-[4/5] overflow-hidden bg-arena">
          {img && (
            <Image
              src={img.src}
              alt={img.alt}
              fill
              priority={prioridad}
              sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
              className="object-cover object-top transition-transform duration-700 group-hover:scale-105"
            />
          )}
          {!p.inStock && (
            <span className="absolute left-3 top-3 bg-white/90 px-2 py-1 text-[10px] uppercase tracking-widest text-tinta">Agotado</span>
          )}
        </div>
        <h3 className="mt-4 text-[15px] font-normal text-tinta">{p.name}</h3>
        <p className="mt-1 text-[15px] text-cafe">{formatoRangoUsd(p.price, p.priceMax)}</p>
      </Link>
    </article>
  );
}

export function GrillaProductos({ productos, vacio = "No hay productos en esta sección por el momento." }: { productos: Product[]; vacio?: string }) {
  if (!productos.length) return <p className="py-16 text-center">{vacio}</p>;
  return (
    <div className="grid grid-cols-2 gap-x-5 gap-y-10 sm:grid-cols-3 lg:grid-cols-4">
      {productos.map((p, i) => (
        <TarjetaProducto key={p.id} p={p} prioridad={i < 4} />
      ))}
    </div>
  );
}

export function TarjetaCategoria({ c }: { c: Category }) {
  return (
    <Link href={`/product-category/${c.slug}/`} className="group relative block aspect-[4/5] overflow-hidden bg-cafe-100">
      {c.image && (
        <Image src={c.image} alt="" fill sizes="(min-width: 1024px) 33vw, 50vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-black/35 to-transparent to-40%" />
      <h3 className="absolute left-5 top-5 text-[17px] uppercase tracking-wide text-white md:text-[20px]">{c.name}</h3>
    </Link>
  );
}

export function EsqueletoGrilla({ n = 8 }: { n?: number }) {
  return (
    <div className="grid animate-pulse grid-cols-2 gap-x-5 gap-y-10 sm:grid-cols-3 lg:grid-cols-4" aria-busy="true" aria-label="Cargando productos">
      {Array.from({ length: n }, (_, i) => (
        <div key={i}>
          <div className="aspect-[4/5] bg-arena" />
          <div className="mt-4 h-3 w-3/4 bg-arena" />
          <div className="mt-2 h-3 w-1/4 bg-arena" />
        </div>
      ))}
    </div>
  );
}

export function EsqueletoCategorias({ n = 6 }: { n?: number }) {
  return (
    <div className="grid animate-pulse grid-cols-2 gap-5 lg:grid-cols-3" aria-busy="true" aria-label="Cargando categorías">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="aspect-[4/5] bg-arena" />
      ))}
    </div>
  );
}

export function Migas({ items }: { items: { href?: string; etiqueta: string }[] }) {
  return (
    <nav aria-label="Ruta de navegación" className="text-[12px] text-texto">
      <ol className="flex flex-wrap items-center gap-2">
        {items.map((it, i) => (
          <li key={i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden="true">/</span>}
            {it.href ? <Link href={it.href} className="hover:text-cafe">{it.etiqueta}</Link> : <span aria-current="page" className="text-tinta">{it.etiqueta}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
