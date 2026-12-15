"use client";

import Link from "next/link";

export default function ErrorGeneral({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <section className="contenedor py-40 text-center">
      <h1 className="text-[30px] uppercase">No pudimos cargar esta página</h1>
      <p className="mx-auto mt-4 max-w-md">Estamos teniendo un problema temporal con el catálogo. Intente nuevamente en unos instantes.</p>
      <div className="mt-10 flex justify-center gap-4">
        <button type="button" className="boton-solido" onClick={() => retry()}>Reintentar</button>
        <Link href="/" className="boton">Volver al inicio</Link>
      </div>
    </section>
  );
}
