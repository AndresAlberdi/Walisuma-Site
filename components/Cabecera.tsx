"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { NAVEGACION } from "@/lib/content/sitio";
import { useCarrito } from "./carrito/useCarrito";
import { IconoBolsa, IconoBuscar, IconoCerrar, IconoMenu } from "./Iconos";

export interface CategoriaMenu {
  slug: string;
  name: string;
}

/*
 * La cabecera es transparente solo si la página tiene un héroe (elemento [data-heroe])
 * y no se ha desplazado ni abierto el menú. Se resuelve con CSS (:has) para no leer la
 * ruta durante el prerenderizado, que la convertiría en dato de tiempo de solicitud.
 */
function EnlaceActivo({ href, children, className }: { href: string; children: React.ReactNode; className: string }) {
  const ruta = usePathname();
  const activo = href === "/" ? ruta === "/" : ruta.startsWith(href);
  return (
    <Link href={href} className={`${className} ${activo ? "underline decoration-1 underline-offset-[6px]" : ""}`} aria-current={activo ? "page" : undefined}>
      {children}
    </Link>
  );
}

function EnlaceNav(p: { href: string; children: React.ReactNode; className: string }) {
  return (
    <Suspense fallback={<Link href={p.href} className={p.className}>{p.children}</Link>}>
      <EnlaceActivo {...p} />
    </Suspense>
  );
}

export function Cabecera({ categorias }: { categorias: CategoriaMenu[] }) {
  const { cantidadTotal } = useCarrito();
  const [desplazado, setDesplazado] = useState(false);
  const [abierto, setAbierto] = useState(false);

  useEffect(() => {
    const alDesplazar = () => setDesplazado(window.scrollY > 40);
    alDesplazar();
    window.addEventListener("scroll", alDesplazar, { passive: true });
    return () => window.removeEventListener("scroll", alDesplazar);
  }, []);

  const cerrar = () => setAbierto(false);
  const solida = desplazado || abierto;

  return (
    <header
      data-solida={solida ? "" : undefined}
      className="fixed inset-x-0 top-0 z-50 bg-white text-tinta shadow-[0_1px_0_rgba(0,0,0,0.06)] transition-colors duration-300 [body:has([data-heroe])_&:not([data-solida])]:bg-transparent [body:has([data-heroe])_&:not([data-solida])]:text-white [body:has([data-heroe])_&:not([data-solida])]:shadow-none"
    >
      <div className="flex h-[76px] items-center justify-between px-5 md:px-8">
        <Link href="/" aria-label="Walisuma, inicio" className="relative block h-[38px] w-[130px] shrink-0 md:h-[44px] md:w-[150px]" onClick={cerrar}>
          <Image src="/media/sitio/logo-oscuro.png" alt="Walisuma" fill priority sizes="150px" className="object-contain [body:has([data-heroe])_header:not([data-solida])_&]:hidden" />
          <Image src="/media/sitio/logo-claro.png" alt="" fill priority sizes="150px" className="hidden object-contain [body:has([data-heroe])_header:not([data-solida])_&]:block" />
        </Link>

        <nav aria-label="Principal" className="hidden lg:block">
          <ul className="flex items-center gap-9 text-[11px] font-normal uppercase tracking-[0.12em]">
            {NAVEGACION.map((n) => {
              const hijos =
                "categorias" in n && n.categorias
                  ? categorias.map((c) => ({ href: `/product-category/${c.slug}/`, etiqueta: c.name }))
                  : "hijos" in n
                    ? n.hijos
                    : [];
              return (
                <li key={n.href} className="group relative">
                  <EnlaceNav href={n.href} className="inline-block py-7 transition-opacity hover:opacity-70">
                    {n.etiqueta}
                  </EnlaceNav>
                  {hijos.length > 0 && (
                    <ul className="invisible absolute left-1/2 top-full min-w-56 -translate-x-1/2 bg-white py-3 text-tinta opacity-0 shadow-lg transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
                      {hijos.map((h) => (
                        <li key={h.href}>
                          <Link href={h.href} className="block px-6 py-2 text-[11px] tracking-[0.1em] hover:bg-arena">
                            {h.etiqueta}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="flex items-center gap-5">
          <Link href="/buscar/" aria-label="Buscar productos" className="hover:opacity-70" onClick={cerrar}>
            <IconoBuscar className="h-6 w-6" />
          </Link>
          <Link href="/carrito/" aria-label={`Carrito, ${cantidadTotal} artículos`} className="relative hover:opacity-70" onClick={cerrar}>
            <IconoBolsa className="h-6 w-6" />
            <span className="absolute -right-2 -top-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-cafe px-1 text-[10px] font-semibold text-white">
              {cantidadTotal}
            </span>
          </Link>
          <button
            type="button"
            className="lg:hidden"
            aria-expanded={abierto}
            aria-controls="menu-movil"
            aria-label={abierto ? "Cerrar menú" : "Abrir menú"}
            onClick={() => setAbierto((v) => !v)}
          >
            {abierto ? <IconoCerrar /> : <IconoMenu />}
          </button>
        </div>
      </div>

      {abierto && (
        <nav id="menu-movil" aria-label="Menú móvil" className="max-h-[calc(100vh-76px)] overflow-y-auto border-t border-linea bg-white px-5 pb-8 lg:hidden">
          <ul className="divide-y divide-linea text-[12px] uppercase tracking-[0.12em] text-tinta" onClick={(e) => (e.target as HTMLElement).closest("a") && cerrar()}>
            {NAVEGACION.map((n) => (
              <li key={n.href} className="py-3">
                <Link href={n.href} className="block py-1">
                  {n.etiqueta}
                </Link>
                {"categorias" in n && n.categorias && (
                  <ul className="mt-1 grid grid-cols-2 gap-x-4 pl-3 text-[11px] text-texto">
                    {categorias.map((c) => (
                      <li key={c.slug}>
                        <Link href={`/product-category/${c.slug}/`} className="block py-1.5">
                          {c.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {"hijos" in n && (
                  <ul className="mt-1 pl-3 text-[11px] text-texto">
                    {n.hijos.map((h) => (
                      <li key={h.href}>
                        <Link href={h.href} className="block py-1.5">
                          {h.etiqueta}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}
