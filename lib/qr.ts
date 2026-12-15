import QRCode from "qrcode";

/** Genera el QR como data URL SVG (se muestra en <img>, sin ejecutar contenido). */
export async function qrComoDataUrl(contenido: string): Promise<string> {
  const svg = await QRCode.toString(contenido, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 320 });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
