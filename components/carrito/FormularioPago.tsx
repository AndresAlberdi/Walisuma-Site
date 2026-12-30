"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { MENSAJE_TASA_VENCIDA, fechaCorta, formatoBob, formatoUsd, usdABob } from "@/lib/currency";
import { useAntiBot } from "./useAntiBot";
import { useCarrito } from "./useCarrito";
import { useCotizacion } from "./useCotizacion";
import { rutaPedido } from "@/lib/pedido-token";

export const claveQr = (ref: string) => `walisuma.qr.${ref}`;

export function FormularioPago() {
  const { items, vaciar } = useCarrito();
  const router = useRouter();
  const [envio, setEnvio] = useState("recojo");
  const { datos, error } = useCotizacion(items, envio);
  const [enviando, setEnviando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const antiBot = useAntiBot("checkout");
  const requiereDireccion = envio !== "recojo";

  if (!items.length) {
    return (
      <div className="py-16 text-center">
        <p>No hay productos en su carrito.</p>
        <Link href="/tienda/" className="boton mt-8">Ir a la tienda</Link>
      </div>
    );
  }

  async function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setEnviando(true);
    setFallo(null);
    try {
      const r = await fetch("/api/checkout/", {
        method: "POST",
        headers: { "content-type": "application/json", ...antiBot.cabeceras },
        body: JSON.stringify({
          items: items.map((i) => ({ productId: i.productId, variantId: i.variantId, options: i.options, quantity: i.quantity })),
          shippingId: envio,
          acceptTerms: f.acceptTerms === "on",
          customer: {
            name: f.name,
            email: f.email,
            phone: f.phone,
            documentId: f.documentId || undefined,
            address: f.address || undefined,
            city: f.city || undefined,
            notes: f.notes || undefined,
          },
        }),
      });
      const j = await r.json();
      if (!r.ok) {
        const detalle = Array.isArray(j.detalles) ? ` (${j.detalles.map((d: { mensaje?: string; message?: string }) => d.mensaje ?? d.message).join("; ")})` : "";
        throw new Error(`${j.error ?? "No se pudo crear el pedido"}${detalle}`);
      }
      sessionStorage.setItem(claveQr(j.ref), JSON.stringify(j.qr));
      vaciar();
      // Next puede conservar esta página oculta: sin esto, otra compra encontraría el botón ocupado.
      setEnviando(false);
      router.push(rutaPedido(j.ref, j.token));
    } catch (err) {
      setFallo((err as Error).message);
      antiBot.reiniciar();
      setEnviando(false);
    }
  }

  const q = datos?.quote;
  const tasaVencida = Boolean(datos?.rate.stale);
  const bloqueado = !q || q.issues.length > 0 || enviando || tasaVencida || !antiBot.listo;

  return (
    <form onSubmit={enviar} className="grid gap-12 lg:grid-cols-[1fr_380px]">
      <div className="space-y-10">
        <fieldset>
          <legend className="mb-5 text-[18px] uppercase text-cafe">Sus datos</legend>
          <div className="grid gap-6 sm:grid-cols-2">
            <label className="block sm:col-span-2"><span className="etiqueta">Nombre completo *</span><input name="name" required minLength={3} maxLength={120} autoComplete="name" className="campo" /></label>
            <label className="block"><span className="etiqueta">Correo electrónico *</span><input name="email" type="email" required maxLength={160} autoComplete="email" className="campo" /></label>
            <label className="block"><span className="etiqueta">Teléfono / WhatsApp *</span><input name="phone" type="tel" required pattern="[+0-9 \(\)\-]{6,30}" maxLength={30} autoComplete="tel" className="campo" /></label>
            <label className="block sm:col-span-2"><span className="etiqueta">CI o NIT para la factura (opcional)</span><input name="documentId" maxLength={30} className="campo" /></label>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-5 text-[18px] uppercase text-cafe">Entrega</legend>
          <div className="space-y-3">
            {(datos?.shippingMethods ?? []).map((m) => (
              <label key={m.id} className={`flex cursor-pointer items-center justify-between gap-4 border p-4 ${envio === m.id ? "border-cafe" : "border-linea"}`}>
                <span className="flex items-center gap-3">
                  <input type="radio" name="shipping" value={m.id} checked={envio === m.id} onChange={() => setEnvio(m.id)} className="accent-cafe" />
                  <span className="text-tinta">{m.label}</span>
                </span>
                <span className="text-cafe">{m.priceUsd ? formatoUsd(m.priceUsd) : "Sin costo"}</span>
              </label>
            ))}
          </div>
          {requiereDireccion && (
            <div className="mt-6 grid gap-6 sm:grid-cols-2">
              <label className="block sm:col-span-2"><span className="etiqueta">Dirección *</span><input name="address" required maxLength={240} autoComplete="street-address" className="campo" /></label>
              <label className="block"><span className="etiqueta">Ciudad *</span><input name="city" required maxLength={80} autoComplete="address-level2" className="campo" /></label>
            </div>
          )}
          <label className="mt-6 block"><span className="etiqueta">Notas del pedido (opcional)</span><textarea name="notes" maxLength={500} rows={3} className="campo resize-y" /></label>
        </fieldset>
      </div>

      <aside className="h-fit bg-cafe-100/40 p-7">
        <h2 className="text-[18px] uppercase text-cafe">Su pedido</h2>
        {error && <p role="alert" className="mt-4 text-terracota">{error}</p>}
        <ul className="mt-5 space-y-3 text-[13px]">
          {q?.lines.map((l) => (
            <li key={`${l.productId}-${l.variantId}-${l.optionsLabel}`} className="flex justify-between gap-4">
              <span>{l.name}{l.optionsLabel && <><br /><span className="text-[12px]">{l.optionsLabel}</span></>} × {l.quantity}</span>
              <span className="text-tinta">{formatoUsd(l.subtotal)}</span>
            </li>
          ))}
        </ul>
        {q && q.issues.length > 0 && (
          <p role="alert" className="mt-4 text-[13px] text-terracota">
            Hay productos que requieren atención. <Link href="/carrito/" className="underline">Revisar carrito</Link>
          </p>
        )}
        <dl className="mt-5 space-y-2 border-t border-linea pt-4 text-[14px]">
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="text-tinta">{q ? formatoUsd(q.subtotal) : "…"}</dd></div>
          <div className="flex justify-between"><dt>Envío</dt><dd className="text-tinta">{q?.shipping ? formatoUsd(q.shipping.price) : "…"}</dd></div>
          <div className="flex justify-between text-[17px]"><dt className="text-tinta">Total</dt><dd className="text-cafe">{q ? formatoUsd(q.total) : "…"}</dd></div>
          {q && datos && !tasaVencida && (
            <div className="flex justify-between text-[13px]">
              <dt>A pagar con QR</dt>
              <dd className="text-tinta">{formatoBob(usdABob(q.total, datos.rate.usdToBob))}</dd>
            </div>
          )}
        </dl>
        {datos && !tasaVencida && (
          <p className="mt-2 text-[11px]">
            Tipo de cambio{datos.rate.effectiveDate ? ` oficial del BCB vigente al ${fechaCorta(datos.rate.effectiveDate)}` : ""}: Bs {datos.rate.usdToBob.toFixed(2)} por USD. El monto final se fija al generar el QR.
          </p>
        )}
        {tasaVencida && (
          <p role="alert" className="mt-4 text-[13px] text-terracota">
            {MENSAJE_TASA_VENCIDA}
          </p>
        )}
        <label className="mt-6 flex items-start gap-3 text-[13px]">
          <input type="checkbox" name="acceptTerms" required className="mt-1 accent-cafe" />
          <span>He leído y acepto la <Link href="/privacy-policy/" className="underline" target="_blank">política de cambios y devoluciones</Link>.</span>
        </label>
        <p className="mt-3 text-[12px] font-normal">
          Usaremos sus datos solo para procesar y entregar su pedido, según nuestra{" "}
          <Link href="/politica-de-privacidad/" className="underline" target="_blank" rel="noopener noreferrer">política de privacidad</Link>.
        </p>
        {antiBot.control}
        {fallo && <p role="alert" className="mt-4 text-[13px] text-terracota">{fallo}</p>}
        <button type="submit" className="boton-solido mt-6 w-full" disabled={bloqueado}>
          {enviando ? "Generando QR…" : "Pagar con QR"}
        </button>
      </aside>
    </form>
  );
}
