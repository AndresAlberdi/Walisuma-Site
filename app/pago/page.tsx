import type { Metadata } from "next";
import { BajoCabecera } from "@/components/Bloques";
import { FormularioPago } from "@/components/carrito/FormularioPago";

export const metadata: Metadata = { title: "Finalizar compra", robots: { index: false } };

export default function Pago() {
  return (
    <>
      <BajoCabecera />
      <section className="contenedor py-14">
        <h1 className="titulo-seccion mb-10">Finalizar compra</h1>
        <FormularioPago />
      </section>
    </>
  );
}
