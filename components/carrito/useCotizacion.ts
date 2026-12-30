"use client";

import { useEffect, useState } from "react";
import type { Quote } from "@/lib/commerce/types";
import type { ItemCarrito } from "./useCarrito";

export interface RespuestaCotizacion {
  quote: Quote;
  shippingMethods: { id: string; label: string; priceUsd: number }[];
  rate: { usdToBob: number; source: string; effectiveDate: string | null; stale: boolean };
}

/** Cotización autoritativa del servidor para los ítems del carrito. */
export function useCotizacion(items: ItemCarrito[], shippingId?: string) {
  const [datos, setDatos] = useState<RespuestaCotizacion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clave = JSON.stringify([items.map((i) => [i.productId, i.variantId, i.options, i.quantity]), shippingId]);

  useEffect(() => {
    const control = new AbortController();
    const cuerpo = {
      items: items.map((i) => ({ productId: i.productId, variantId: i.variantId, options: i.options, quantity: i.quantity })),
      shippingId,
    };
    fetch("/api/carrito/cotizar/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cuerpo),
      signal: control.signal,
    })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? "No se pudo calcular el total");
        setDatos(j);
        setError(null);
      })
      .catch((e: Error) => {
        if (e.name !== "AbortError") setError(e.message);
      });
    return () => control.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `clave` resume items y envío
  }, [clave]);

  return { datos, error };
}
