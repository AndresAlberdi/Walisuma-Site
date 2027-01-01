import type { NextConfig } from "next";

/**
 * Política de contenido. Next.js inserta scripts en línea para la hidratación del
 * shell prerenderizado; usar nonces obligaría a renderizar todo por solicitud y
 * perder el prerenderizado parcial, por lo que se admite 'unsafe-inline' en scripts
 * y se compensa con el resto de directivas restrictivas. El único origen externo es el de
 * Cloudflare Turnstile (anti-bot del pago). Va en todas las páginas porque, al navegar desde
 * el carrito sin recargar, rige la CSP de la primera página abierta.
 * En desarrollo React requiere eval() para reconstruir pilas de llamadas; nunca
 * se permite en la compilación de producción.
 */
const EVAL_DESARROLLO = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
const TURNSTILE = "https://challenges.cloudflare.com";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${TURNSTILE}${EVAL_DESARROLLO}`,
  `frame-src ${TURNSTILE}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const nextConfig: NextConfig = {
  output: "standalone",
  // La imagen corre en Debian (glibc, x64): las variantes musl y wasm32 de sharp
  // que el rastreo copia no se usan nunca y suman ~27 MB.
  outputFileTracingExcludes: {
    "*": ["node_modules/@img/sharp-libvips-linuxmusl-*/**", "node_modules/@img/sharp-linuxmusl-*/**", "node_modules/@img/sharp-wasm32/**"],
  },
  // Mismas URLs que WordPress (con barra final) para conservar el posicionamiento al migrar el DNS.
  trailingSlash: true,
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    // Las fotos se convierten en el servidor (1 vCPU, 512 MiB). AVIF agota esa memoria con
    // pocas fotos a la vez y el contenedor muere: solo WebP. Ninguna foto del sitio supera
    // ~1.900 px de ancho, así que 2048 y 3840 px solo sumaban trabajo; 750 y 1080 px se
    // cubren con 828 y 1200.
    formats: ["image/webp"],
    deviceSizes: [640, 828, 1200, 1920],
    localPatterns: [
      { pathname: "/media/**", search: "" },
      { pathname: "/api/media/**", search: "" },
    ],
    minimumCacheTTL: 2678400,
    // En Cloud Run los archivos escritos ocupan la memoria de la instancia.
    maximumDiskCacheSize: 64 * 1024 * 1024,
  },
  async redirects() {
    return [
      // Rutas de WooCommerce/WordPress sin equivalente directo.
      { source: "/shop", destination: "/tienda/", permanent: true },
      { source: "/cart", destination: "/carrito/", permanent: true },
      { source: "/checkout", destination: "/pago/", permanent: true },
      { source: "/mi-cuenta", destination: "/tienda/", permanent: false },
      { source: "/wishlist", destination: "/tienda/", permanent: false },
      { source: "/user-dashboard", destination: "/tienda/", permanent: false },
      { source: "/parallax-presentation", destination: "/", permanent: true },
      { source: "/login-customizer", destination: "/", permanent: true },
      { source: "/cuidado-de-prendas-de-alpaca", destination: "/portfolio-item/camelidos/", permanent: true },
      { source: "/feed", destination: "/", permanent: true },
      // Archivos de WordPress con contenido indexado: van directo a su equivalente, sin cadenas.
      { source: "/product-category/carteras-billeteras/carteras", destination: "/product-category/carteras/", permanent: true },
      { source: "/product-category/carteras-billeteras/billeteras", destination: "/product-category/billeteras/", permanent: true },
      { source: "/product-category/sin_categoria", destination: "/tienda/", permanent: true },
      { source: "/category/cuidado-de-productos", destination: "/noticias/", permanent: true },
      { source: "/category/cuidado-de-productos/productos-de-alpaca", destination: "/noticias/", permanent: true },
      { source: "/portfolio-category/materiales", destination: "/materiales/", permanent: true },
      { source: "/portfolio-item", destination: "/materiales/", permanent: true },
      // Búsqueda de WordPress: /?s=término
      { source: "/", has: [{ type: "query", key: "s", value: "(?<q>.*)" }], destination: "/buscar/?q=:q", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CSP },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/media/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=2592000, stale-while-revalidate=86400" }],
      },
    ];
  },
};

export default nextConfig;
