import Image from "next/image";
import Link from "next/link";
import { CONTACTO } from "@/lib/content/sitio";
import { IconoReloj, IconoUbicacion } from "./Iconos";
import { BotonWhatsapp, RedesSociales } from "./Redes";

export function Pie() {
  return (
    <footer className="bg-cafe text-[13px] text-white/80">
      <div className="contenedor grid gap-10 py-14 text-center md:grid-cols-4 md:items-start">
        <div className="flex justify-center md:justify-start">
          <Image src="/media/sitio/logo-claro.png" alt="Walisuma" width={200} height={59} className="h-auto w-[170px]" />
        </div>
        <nav aria-label="Pie de página">
          <ul className="space-y-2 text-[11px] uppercase tracking-[0.12em]">
            <li><Link href="/tienda/" className="hover:text-white">Tienda</Link></li>
            <li><Link href="/contactenos/" className="hover:text-white">Contáctanos</Link></li>
            <li><Link href="/privacy-policy/" className="hover:text-white">Cambios y devoluciones</Link></li>
            <li><Link href="/politica-de-privacidad/" className="hover:text-white">Política de privacidad</Link></li>
          </ul>
          <RedesSociales className="mt-3 justify-center text-white/80 [&_a:hover]:text-white" />
        </nav>
        <div className="flex flex-col items-center gap-2">
          <IconoUbicacion />
          <p>{CONTACTO.direccion}<br />{CONTACTO.ciudad}</p>
        </div>
        <div className="flex flex-col items-center gap-2">
          <IconoReloj />
          <p>
            <span className="text-white">Walisuma</span><br />
            Horarios de atención:<br />
            {CONTACTO.horarios.map((h) => (<span key={h}>{h}<br /></span>))}
          </p>
          <p className="mt-2"><span className="text-white">Gift Shop</span><br />{CONTACTO.giftShop}</p>
        </div>
      </div>
      <div className="border-t border-white/10 py-4 text-center text-[11px] text-white/50">
        © Walisuma — Lo mejor de Bolivia.
        {CONTACTO.razonSocial && (
          <span className="block text-white/75 md:inline">
            <span className="hidden md:inline"> · </span>
            {CONTACTO.razonSocial}
            {CONTACTO.nit && <> · NIT {CONTACTO.nit}</>}
          </span>
        )}
      </div>
      <BotonWhatsapp />
    </footer>
  );
}
