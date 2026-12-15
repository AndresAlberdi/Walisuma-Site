"use client";

import { useMemo, useSyncExternalStore } from "react";

/**
 * Carrito en el navegador (localStorage), expuesto como almacén externo de React.
 * Guarda la selección y una instantánea para mostrarla al instante; los precios
 * válidos los recalcula siempre el servidor (POST /api/carrito/cotizar/).
 *
 * Cada componente lee el almacén con su propio useSyncExternalStore (no hay
 * contexto): así React usa la instantánea del servidor mientras hidrata cada
 * límite <Suspense>, aunque otro ya se haya hidratado y leído localStorage.
 */

export interface ItemCarrito {
  clave: string;
  productId: string;
  variantId: string | null;
  options: Record<string, string>;
  quantity: number;
  nombre: string;
  etiqueta: string;
  imagen: string | null;
  precio: number;
  slug: string;
}

export interface Carrito {
  items: ItemCarrito[];
  cantidadTotal: number;
  agregar: (i: Omit<ItemCarrito, "clave" | "quantity">, cantidad?: number) => void;
  actualizar: (clave: string, cantidad: number) => void;
  quitar: (clave: string) => void;
  vaciar: () => void;
}

const CLAVE_ALMACEN = "walisuma.carrito.v1";
const VACIO: ItemCarrito[] = [];
const oyentes = new Set<() => void>();
let instantanea: ItemCarrito[] | null = null;

const claveDe = (productId: string, variantId: string | null, options: Record<string, string>) =>
  `${productId}:${variantId ?? "-"}:${Object.entries(options).sort().map(([k, v]) => `${k}=${v}`).join("&")}`;

function leer(): ItemCarrito[] {
  try {
    const crudo = JSON.parse(localStorage.getItem(CLAVE_ALMACEN) ?? "[]");
    return Array.isArray(crudo) ? crudo.filter((i) => i && typeof i.productId === "string").slice(0, 30) : [];
  } catch {
    return [];
  }
}

const obtener = () => (instantanea ??= leer());

function escribir(fn: (prev: ItemCarrito[]) => ItemCarrito[]) {
  instantanea = fn(obtener());
  localStorage.setItem(CLAVE_ALMACEN, JSON.stringify(instantanea));
  oyentes.forEach((o) => o());
}

function suscribir(oyente: () => void) {
  oyentes.add(oyente);
  const alCambiar = (e: StorageEvent) => {
    if (e.key !== CLAVE_ALMACEN) return;
    instantanea = null;
    oyente();
  };
  window.addEventListener("storage", alCambiar);
  return () => {
    oyentes.delete(oyente);
    window.removeEventListener("storage", alCambiar);
  };
}

const acciones = {
  agregar: (i: Omit<ItemCarrito, "clave" | "quantity">, cantidad = 1) =>
    escribir((prev) => {
      const clave = claveDe(i.productId, i.variantId, i.options);
      if (prev.some((x) => x.clave === clave)) {
        return prev.map((x) => (x.clave === clave ? { ...x, ...i, quantity: Math.min(10, x.quantity + cantidad) } : x));
      }
      return [...prev, { ...i, clave, quantity: Math.min(10, cantidad) }].slice(0, 30);
    }),
  actualizar: (clave: string, cantidad: number) =>
    escribir((prev) => prev.map((x) => (x.clave === clave ? { ...x, quantity: Math.max(1, Math.min(10, cantidad)) } : x))),
  quitar: (clave: string) => escribir((prev) => prev.filter((x) => x.clave !== clave)),
  vaciar: () => escribir(() => []),
};

const instantaneaServidor = () => VACIO;

export function useCarrito(): Carrito {
  const items = useSyncExternalStore(suscribir, obtener, instantaneaServidor);
  return useMemo(() => ({ items, cantidadTotal: items.reduce((a, i) => a + i.quantity, 0), ...acciones }), [items]);
}
