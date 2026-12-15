import "@fontsource-variable/nunito-sans";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Cabecera } from "@/components/Cabecera";
import { Pie } from "@/components/Pie";
import { obtenerCatalogo } from "@/lib/commerce";
import { categoriasRaiz } from "@/lib/commerce/catalog";

export const metadata: Metadata = {
  metadataBase: new URL("https://walisuma.bo"),
  title: { default: "Walisuma — Lo mejor de Bolivia", template: "%s — Walisuma" },
  description:
    "Productos bolivianos high-end: tradición, historia y materiales bolivianos como alpaca, vicuña, cuero y bolivianita, trabajados a mano por productores de todo el país.",
  openGraph: {
    type: "website",
    locale: "es_BO",
    siteName: "Walisuma",
    images: [{ url: "/media/sitio/slider-1.jpg", width: 1920, height: 900 }],
  },
};

export const viewport: Viewport = { themeColor: "#47312f" };

async function CabeceraConCategorias() {
  const catalogo = await obtenerCatalogo();
  return <Cabecera categorias={categoriasRaiz(catalogo).map((c) => ({ slug: c.slug, name: c.name }))} />;
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es-BO">
      <body className="flex min-h-screen flex-col">
        <a href="#contenido" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:bg-white focus:px-4 focus:py-2">
          Saltar al contenido
        </a>
        <Suspense fallback={<Cabecera categorias={[]} />}>
          <CabeceraConCategorias />
        </Suspense>
        <main id="contenido" className="flex-1">
          {children}
        </main>
        <Pie />
      </body>
    </html>
  );
}
