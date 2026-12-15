import { getCommerce } from "@/lib/commerce";
import { error, manejar } from "@/lib/http";
import { OdooCommerceProvider } from "@/lib/odoo/provider";

/** Modelos y campo de imagen permitidos: el proxy no expone otros binarios de Odoo. */
const PERMITIDOS: Record<string, string> = {
  "product.template": "image_1024",
  "product.image": "image_1024",
  "product.public.category": "image_1024",
};

function tipoMime(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (b.subarray(0, 3).toString() === "GIF") return "image/gif";
  return null; // SVG y otros formatos se rechazan (riesgo de XSS)
}

/**
 * Proxy de imágenes de Odoo: la versión en la ruta (write_date) hace la URL inmutable,
 * por lo que se cachea un año en el navegador y en Cloud CDN.
 */
export const GET = manejar(async (_req: Request, ctx: RouteContext<"/api/media/odoo/[modelo]/[id]/[version]">) => {
  const { modelo, id } = await ctx.params;
  const campo = PERMITIDOS[modelo];
  const n = Number(id);
  const commerce = getCommerce();
  if (!campo || !Number.isInteger(n) || n <= 0 || !(commerce instanceof OdooCommerceProvider)) return error("No encontrado", 404);
  const binario = await commerce.imagen(modelo, n, campo);
  const mime = binario && tipoMime(binario);
  if (!binario || !mime) return error("No encontrado", 404);
  return new Response(new Uint8Array(binario), {
    headers: {
      "content-type": mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
});
