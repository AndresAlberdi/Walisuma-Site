import type { Metadata } from "next";
import { Suspense } from "react";
import { BajoCabecera } from "@/components/Bloques";
import { EstadoPedido } from "@/components/carrito/EstadoPedido";

export const metadata: Metadata = { title: "Su pedido", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Pedido() {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-14">
        <Suspense fallback={<div className="mx-auto h-96 max-w-md animate-pulse bg-arena" aria-busy="true" />}>
          <EstadoPedido />
        </Suspense>
      </section>
    </>
  );
}
