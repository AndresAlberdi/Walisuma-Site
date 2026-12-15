import type { Metadata } from "next";
import { BajoCabecera } from "@/components/Bloques";
import { VistaCarrito } from "@/components/carrito/VistaCarrito";

export const metadata: Metadata = { title: "Carrito", robots: { index: false } };

export default function Carrito() {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-14">
        <h1 className="titulo-seccion mb-10">Carrito</h1>
        <VistaCarrito />
      </section>
    </>
  );
}
