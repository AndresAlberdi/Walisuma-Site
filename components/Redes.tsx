import { enlaceWhatsapp, mensajeGeneral, redesSociales, type RedSocial } from "@/lib/redes";
import { IconoFacebook, IconoInstagram, IconoWhatsapp } from "./Iconos";

const ICONOS: Record<RedSocial["id"], typeof IconoFacebook> = {
  facebook: IconoFacebook,
  instagram: IconoInstagram,
  whatsapp: IconoWhatsapp,
};

/** Íconos de las redes de Walisuma (Facebook, Instagram si está publicada, WhatsApp). */
export function RedesSociales({ className = "" }: { className?: string }) {
  return (
    <ul className={`flex items-center gap-1 ${className}`} aria-label="Redes sociales de Walisuma">
      {redesSociales().map((r) => {
        const Icono = ICONOS[r.id];
        return (
          <li key={r.id}>
            <a
              href={r.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${r.etiqueta} (se abre en una pestaña nueva)`}
              className="inline-flex h-11 w-11 items-center justify-center transition-opacity hover:opacity-70"
            >
              <Icono />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Botón flotante de WhatsApp (asistente de NovuChat). El de la ficha de producto
 * lleva `producto` y oculta al general por CSS (`body:has(...)` en globals.css).
 */
export function BotonWhatsapp({ mensaje = mensajeGeneral(), producto = false }: { mensaje?: string; producto?: boolean }) {
  return (
    <a
      href={enlaceWhatsapp(mensaje)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={producto ? "Consultar este producto por WhatsApp (se abre en una pestaña nueva)" : "Escribir a Walisuma por WhatsApp (se abre en una pestaña nueva)"}
      data-whatsapp={producto ? "producto" : "general"}
      className="boton-whatsapp"
    >
      <IconoWhatsapp className="h-7 w-7" />
    </a>
  );
}
