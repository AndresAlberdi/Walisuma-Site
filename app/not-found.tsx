import type { Metadata } from "next";
import Link from "next/link";
import { BajoCabecera } from "@/components/Bloques";

export const metadata: Metadata = { title: "Página no encontrada" };

export default function NoEncontrado() {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-28 text-center">
        <p className="text-[12px] uppercase tracking-[0.3em]">Error 404</p>
        <h1 className="mt-4 text-[34px] uppercase">Página no encontrada</h1>
        <p className="mx-auto mt-4 max-w-md">Es posible que el producto ya no esté disponible o que la dirección haya cambiado.</p>
        <Link href="/tienda/" className="boton mt-10">Ir a la tienda</Link>
      </section>
    </>
  );
}
