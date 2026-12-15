"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";

export interface Slide {
  imagen: string;
  titulo: string;
}

export function Slider({ slides }: { slides: Slide[] }) {
  const [actual, setActual] = useState(0);
  const [pausado, setPausado] = useState(false);

  useEffect(() => {
    if (pausado || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setActual((i) => (i + 1) % slides.length), 6500);
    return () => clearInterval(t);
  }, [pausado, slides.length]);

  const ir = (d: number) => setActual((i) => (i + d + slides.length) % slides.length);

  return (
    <section
      data-heroe
      className="relative h-[86vh] min-h-[520px] w-full overflow-hidden bg-cafe"
      aria-roledescription="carrusel"
      aria-label="Destacados"
      onMouseEnter={() => setPausado(true)}
      onMouseLeave={() => setPausado(false)}
      onFocus={() => setPausado(true)}
      onBlur={() => setPausado(false)}
    >
      {slides.map((s, i) => (
        <div
          key={s.imagen}
          className={`absolute inset-0 transition-opacity duration-1000 ${i === actual ? "opacity-100" : "opacity-0"}`}
          aria-hidden={i !== actual}
          role="group"
          aria-roledescription="diapositiva"
          aria-label={`${i + 1} de ${slides.length}`}
        >
          <Image src={s.imagen} alt="" fill priority={i === 0} sizes="100vw" className="object-cover" />
        </div>
      ))}
      <div className="absolute inset-0 bg-black/15" />
      <div className="absolute inset-0 flex items-center justify-center px-5">
        <div className="bg-black/35 px-10 py-10 text-center backdrop-blur-[1px] md:px-20">
          <h1 className="mx-auto max-w-[9em] text-[38px] uppercase leading-[1.1] text-white md:text-[52px]">Productos bolivianos high-end</h1>
          <Link href="/tienda/" className="boton-claro mt-8">
            Comprar
          </Link>
        </div>
      </div>
      <button type="button" onClick={() => ir(-1)} aria-label="Diapositiva anterior" className="absolute left-4 top-1/2 -translate-y-1/2 p-3 text-3xl font-thin text-white/80 hover:text-white">
        ‹
      </button>
      <button type="button" onClick={() => ir(1)} aria-label="Diapositiva siguiente" className="absolute right-4 top-1/2 -translate-y-1/2 p-3 text-3xl font-thin text-white/80 hover:text-white">
        ›
      </button>
      <div className="absolute bottom-6 left-1/2 flex -translate-x-1/2 gap-2">
        {slides.map((s, i) => (
          <button
            key={s.imagen}
            type="button"
            onClick={() => setActual(i)}
            aria-label={`Ir a la diapositiva ${i + 1}`}
            aria-current={i === actual}
            className={`h-2 w-2 rounded-full ${i === actual ? "bg-white" : "bg-white/40"}`}
          />
        ))}
      </div>
    </section>
  );
}
