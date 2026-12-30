import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

const tokens: Record<string, string> = {};
for (const m of css.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})/gi)) {
  tokens[m[1]] = m[2];
}

type Rgb = [number, number, number];

function aRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function luminancia([r, g, b]: Rgb): number {
  const [R, G, B] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function razon(a: Rgb, b: Rgb): number {
  const [l1, l2] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function sobreBlanco(hex: string, alfa: number): Rgb {
  return aRgb(hex).map((c) => c * alfa + 255 * (1 - alfa)) as Rgb;
}

const BLANCO: Rgb = [255, 255, 255];

describe("contraste WCAG AA del texto gris", () => {
  it.each([
    ["blanco", () => BLANCO],
    ["cafe-100 al 0,4", () => sobreBlanco(tokens["cafe-100"], 0.4)],
    ["cafe-100 al 0,5", () => sobreBlanco(tokens["cafe-100"], 0.5)],
    ["terracota al 0,05", () => sobreBlanco(tokens["terracota"], 0.05)],
  ])("texto sobre %s da al menos 4,5:1", (_nombre, fondo) => {
    expect(razon(aRgb(tokens["texto"]), fondo())).toBeGreaterThanOrEqual(4.5);
  });

  it(".campo usa el placeholder sin opacidad", () => {
    expect(css).toMatch(/placeholder:text-texto(?![/\w-])/);
  });

  it("control: #7a7a7a no llega a 4,5:1 sobre blanco", () => {
    const r = razon(aRgb("#7a7a7a"), BLANCO);
    expect(r).toBeLessThan(4.5);
    expect(r).toBeCloseTo(4.29, 1);
  });
});

describe("contraste WCAG 1.4.11 del botón de WhatsApp", () => {
  it("el ícono blanco sobre el verde y el botón sobre fondo blanco superan 3:1", () => {
    expect(razon(aRgb(tokens["whatsapp"]), BLANCO)).toBeGreaterThanOrEqual(3);
  });

  it("control: el verde de marca #25d366 no llega a 3:1 con blanco", () => {
    expect(razon(aRgb("#25d366"), BLANCO)).toBeLessThan(3);
  });
});
