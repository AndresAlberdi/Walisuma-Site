"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import { atributosDeVariante, etiquetaOpciones, resolverVariante, valoresDisponibles } from "@/lib/commerce/catalog";
import type { Product } from "@/lib/commerce/types";
import { formatoBob, formatoRangoUsd, formatoUsd, usdABob } from "@/lib/currency";
import { useCarrito } from "../carrito/useCarrito";

export function FichaProducto({ p, tasa }: { p: Product; tasa: number | null }) {
  const { agregar } = useCarrito();
  const attrs = atributosDeVariante(p);
  const [seleccion, setSeleccion] = useState<Record<string, string>>({});
  const [imagen, setImagen] = useState(0);
  const [cantidad, setCantidad] = useState(1);
  const [agregado, setAgregado] = useState(false);

  const variante = useMemo(() => (p.type === "variable" ? resolverVariante(p, seleccion) : null), [p, seleccion]);
  const precio = p.type === "variable" ? variante?.price ?? null : p.price;
  const comprable =
    p.type === "variable" ? Boolean(variante && variante.purchasable && variante.inStock) : p.inStock && p.price > 0;
  const faltantes = attrs.filter((a) => !seleccion[a.name]);
  const img = p.images[imagen] ?? p.images[0];

  function elegir(atributo: string, valor: string) {
    setAgregado(false);
    const nueva = { ...seleccion, [atributo]: seleccion[atributo] === valor ? "" : valor };
    if (!nueva[atributo]) delete nueva[atributo];
    const v = resolverVariante(p, nueva);
    if (v?.imageIndex != null) setImagen(v.imageIndex);
    setSeleccion(nueva);
  }

  function alAgregar() {
    if (!comprable || precio == null) return;
    agregar(
      {
        productId: p.id,
        variantId: variante?.id ?? null,
        options: seleccion,
        nombre: p.name,
        etiqueta: etiquetaOpciones(p, seleccion),
        imagen: (variante?.imageIndex != null ? p.images[variante.imageIndex] : p.images[0])?.src ?? null,
        precio,
        slug: p.slug,
      },
      cantidad,
    );
    setAgregado(true);
  }

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-16">
      <div className="flex flex-col-reverse gap-4 md:flex-row">
        {p.images.length > 1 && (
          <ul className="flex gap-3 overflow-x-auto md:w-20 md:flex-col" aria-label="Miniaturas">
            {p.images.map((im, i) => (
              <li key={im.src} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setImagen(i)}
                  aria-label={`Ver imagen ${i + 1}`}
                  aria-current={i === imagen}
                  className={`relative block h-24 w-20 overflow-hidden bg-arena ${i === imagen ? "ring-1 ring-cafe" : "opacity-70 hover:opacity-100"}`}
                >
                  <Image src={im.src} alt="" fill sizes="80px" className="object-cover object-top" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="relative aspect-[4/5] flex-1 overflow-hidden bg-arena">
          {img && <Image src={img.src} alt={img.alt} fill priority sizes="(min-width: 1024px) 50vw, 100vw" className="object-contain" />}
        </div>
      </div>

      <div>
        <h1 className="text-[30px] leading-tight text-tinta md:text-[34px]">{p.name}</h1>
        {p.shortDescription && <div className="prosa mt-4 text-[14px]" dangerouslySetInnerHTML={{ __html: p.shortDescription }} />}
        <p className="mt-4 text-[26px] text-tinta">
          {precio != null ? formatoUsd(precio) : formatoRangoUsd(p.price, p.priceMax)}
        </p>
        {tasa && precio != null && (
          <p className="text-[13px]">Aprox. {formatoBob(usdABob(precio, tasa))} · se cobra en bolivianos con QR</p>
        )}

        {attrs.map((a) => {
          const disponibles = valoresDisponibles(p, a.name, seleccion);
          return (
            <fieldset key={a.name} className="mt-7">
              <legend className="mb-3 text-[13px] font-semibold text-tinta">
                {a.name}
                {seleccion[a.name] && <span className="ml-2 font-light text-texto">{a.values.find((v) => v.slug === seleccion[a.name])?.name}</span>}
              </legend>
              <div className="flex flex-wrap gap-2">
                {a.values.map((v) => {
                  const activo = seleccion[a.name] === v.slug;
                  const ok = disponibles.has(v.slug);
                  return (
                    <button
                      key={v.slug}
                      type="button"
                      onClick={() => elegir(a.name, v.slug)}
                      disabled={!ok && !activo}
                      aria-pressed={activo}
                      className={`min-w-11 border px-3 py-2 text-[12px] transition-colors ${
                        activo ? "border-cafe bg-cafe text-white" : "border-linea text-tinta hover:border-cafe"
                      } disabled:cursor-not-allowed disabled:text-texto/50 disabled:line-through`}
                    >
                      {v.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        <div className="mt-8 flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-[13px]">
            Cantidad
            <select value={cantidad} onChange={(e) => setCantidad(Number(e.target.value))} className="border border-linea bg-white px-3 py-2.5 text-tinta">
              {Array.from({ length: 10 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="boton-solido" onClick={alAgregar} disabled={!comprable}>
            Añadir al carrito
          </button>
        </div>
        <p className="mt-3 min-h-6 text-[13px]" role="status">
          {agregado ? (
            <>
              Producto añadido. <Link href="/carrito/" className="text-cafe underline">Ver carrito</Link>
            </>
          ) : p.type === "variable" && faltantes.length ? (
            `Elija ${faltantes.map((a) => a.name.toLowerCase()).join(" y ")}.`
          ) : !comprable ? (
            "Esta combinación no está disponible por el momento."
          ) : null}
        </p>

        <dl className="mt-8 space-y-1 border-t border-linea pt-6 text-[13px]">
          {(variante?.sku || p.sku) && (
            <div className="flex gap-2"><dt>SKU:</dt><dd className="text-tinta">{variante?.sku || p.sku}</dd></div>
          )}
          {p.attributes.map((a) => (
            <div key={a.name} className="flex gap-2"><dt>{a.name}:</dt><dd className="text-tinta">{a.values.map((v) => v.name).join(", ")}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}
