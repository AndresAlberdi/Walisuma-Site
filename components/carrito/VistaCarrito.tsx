"use client";

import Image from "next/image";
import Link from "next/link";
import { formatoBob, formatoUsd, usdABob } from "@/lib/currency";
import { useCarrito } from "./useCarrito";
import { useCotizacion } from "./useCotizacion";

export function VistaCarrito() {
  const { items, actualizar, quitar } = useCarrito();
  const { datos, error } = useCotizacion(items);

  if (!items.length) {
    return (
      <div className="py-16 text-center">
        <p>Su carrito está vacío.</p>
        <Link href="/tienda/" className="boton mt-8">Ir a la tienda</Link>
      </div>
    );
  }

  const problemas = datos?.quote.issues ?? [];
  const problemaDe = (productId: string, variantId: string | null) =>
    problemas.find((p) => p.productId === productId && p.variantId === variantId)?.message;
  const linea = (productId: string, variantId: string | null) =>
    datos?.quote.lines.find((l) => l.productId === productId && l.variantId === variantId);

  return (
    <div className="grid gap-12 lg:grid-cols-[1fr_340px]">
      <ul className="divide-y divide-linea border-y border-linea">
        {items.map((i) => {
          const l = linea(i.productId, i.variantId);
          const problema = problemaDe(i.productId, i.variantId);
          return (
            <li key={i.clave} className="flex gap-5 py-6">
              <Link href={`/product/${i.slug}/`} className="relative h-32 w-24 shrink-0 overflow-hidden bg-arena">
                {i.imagen && <Image src={i.imagen} alt="" fill sizes="96px" className="object-cover object-top" />}
              </Link>
              <div className="flex flex-1 flex-col">
                <Link href={`/product/${i.slug}/`} className="text-[16px] text-tinta hover:text-cafe">{i.nombre}</Link>
                {i.etiqueta && <p className="text-[13px]">{i.etiqueta}</p>}
                <p className="mt-1 text-[14px] text-cafe">{formatoUsd(l?.unitPrice ?? i.precio)}</p>
                {problema && <p role="alert" className="mt-2 text-[13px] text-terracota">{problema}</p>}
                <div className="mt-auto flex items-center gap-4 pt-3">
                  <label className="flex items-center gap-2 text-[13px]">
                    Cant.
                    <select value={i.quantity} onChange={(e) => actualizar(i.clave, Number(e.target.value))} className="border border-linea bg-white px-2 py-1 text-tinta">
                      {Array.from({ length: 10 }, (_, n) => (<option key={n + 1} value={n + 1}>{n + 1}</option>))}
                    </select>
                  </label>
                  <button type="button" onClick={() => quitar(i.clave)} className="text-[12px] underline hover:text-terracota">Quitar</button>
                </div>
              </div>
              <p className="text-[15px] text-tinta">{l ? formatoUsd(l.subtotal) : "—"}</p>
            </li>
          );
        })}
      </ul>

      <aside className="h-fit bg-cafe-100/40 p-7">
        <h2 className="text-[18px] uppercase text-cafe">Resumen</h2>
        {error && <p role="alert" className="mt-4 text-terracota">{error}</p>}
        <dl className="mt-5 space-y-2 text-[14px]">
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="text-tinta">{datos ? formatoUsd(datos.quote.subtotal) : "…"}</dd></div>
          {datos && !datos.rate.stale && (
            <div className="flex justify-between text-[13px]"><dt>Aprox. en bolivianos</dt><dd>{formatoBob(usdABob(datos.quote.subtotal, datos.rate.usdToBob))}</dd></div>
          )}
        </dl>
        <p className="mt-4 text-[12px]">El envío se elige en el siguiente paso. El pago se realiza con QR en bolivianos al tipo de cambio vigente.</p>
        <Link
          href="/pago/"
          aria-disabled={!datos || problemas.length > 0}
          className={`boton-solido mt-6 w-full ${!datos || problemas.length > 0 ? "pointer-events-none opacity-40" : ""}`}
        >
          Finalizar compra
        </Link>
        {problemas.length > 0 && <p className="mt-3 text-[12px] text-terracota">Quite o corrija los productos marcados para continuar.</p>}
      </aside>
    </div>
  );
}
