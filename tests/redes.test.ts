import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { BotonWhatsapp, RedesSociales } from "@/components/Redes";
import { CONTACTO } from "@/lib/content/sitio";
import { enlaceWhatsapp, mensajeGeneral, mensajeProducto, PREFIJO_ORIGEN, redesSociales } from "@/lib/redes";

const original = { ...CONTACTO };
afterEach(() => Object.assign(CONTACTO, original));

const textoDe = (href: string) => new URL(href).searchParams.get("text");

describe("enlace de WhatsApp (NovuChat)", () => {
  it("abre wa.me con el número oficial y el mensaje general codificado", () => {
    const href = enlaceWhatsapp();
    expect(href.startsWith(`https://wa.me/${CONTACTO.whatsapp}?text=`)).toBe(true);
    expect(textoDe(href)).toBe(mensajeGeneral());
    expect(mensajeGeneral().startsWith(PREFIJO_ORIGEN)).toBe(true);
  });

  it("codifica el mensaje del producto con su nombre y su URL canónica", () => {
    const m = mensajeProducto("Chal de alpaca & vicuña «Ñusta»?", "chal-alpaca");
    const href = enlaceWhatsapp(m);
    expect(href.split("?text=")[1]).not.toMatch(/[ «»&Ñ]/);
    expect(href).toContain("%26");
    expect(textoDe(href)).toBe(m);
    expect(m).toContain("«Chal de alpaca & vicuña «Ñusta»?»");
    expect(m.endsWith("https://walisuma.bo/product/chal-alpaca/")).toBe(true);
  });

  it("quita caracteres de control, acota el nombre y codifica el slug", () => {
    const m = mensajeProducto(`Poncho\n\u0007${"x".repeat(300)}`, "a/b?c");
    expect(m).not.toMatch(/\p{Cc}/u);
    expect(m).toContain("…»");
    expect(m.length).toBeLessThan(260);
    expect(m.endsWith("/product/a%2Fb%3Fc/")).toBe(true);
  });

  it("quita caracteres invisibles de formato y no parte un emoji al acotar", () => {
    const m = mensajeProducto("Chal\u202Eodaerroc\u200B", "chal");
    expect(m).not.toMatch(/\p{Cf}/u);
    const largo = mensajeProducto("🦙".repeat(200), "llama");
    expect(largo).toContain("🦙…»");
    expect(largo).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("rechaza un número mal configurado", () => {
    CONTACTO.whatsapp = "+591 7676";
    expect(() => enlaceWhatsapp()).toThrow(/solo dígitos/);
  });
});

describe("redes sociales", () => {
  it("omite Instagram mientras no tenga URL publicada", () => {
    CONTACTO.instagram = "";
    expect(redesSociales().map((r) => r.id)).toEqual(["facebook", "whatsapp"]);
  });

  it("muestra Instagram cuando se configura", () => {
    CONTACTO.instagram = "https://www.instagram.com/walisuma/";
    expect(redesSociales().map((r) => r.id)).toEqual(["facebook", "instagram", "whatsapp"]);
  });

  it.each([
    ["http://www.instagram.com/walisuma/"],
    ["https://instagram.com.malicioso.example/walisuma"],
    ["javascript:alert(1)"],
  ])("rechaza una URL fuera de los dominios esperados: %s", (url) => {
    CONTACTO.instagram = url;
    expect(() => redesSociales()).toThrow();
  });
});

describe("componentes", () => {
  it("los íconos tienen aria-label y abren en pestaña nueva sin opener ni referrer", () => {
    const html = renderToStaticMarkup(createElement(RedesSociales));
    const anclas = html.match(/<a [^>]*>/g) ?? [];
    expect(anclas).toHaveLength(redesSociales().length);
    for (const a of anclas) {
      expect(a).toMatch(/aria-label="[^"]+"/);
      expect(a).toContain('rel="noopener noreferrer"');
      expect(a).toContain('target="_blank"');
    }
    expect(html).toContain('href="https://www.facebook.com/walisuma.org"');
  });

  it("el botón de la ficha lleva el producto y se distingue del general", () => {
    const m = mensajeProducto("Bolso de cuero", "bolso-cuero");
    const ficha = renderToStaticMarkup(createElement(BotonWhatsapp, { producto: true, mensaje: m }));
    const general = renderToStaticMarkup(createElement(BotonWhatsapp));
    expect(ficha).toContain('data-whatsapp="producto"');
    expect(general).toContain('data-whatsapp="general"');
    const href = ficha.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&") ?? "";
    expect(textoDe(href)).toBe(m);
  });

  it("la hoja de estilos oculta el botón general cuando hay uno de producto", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/body:has\(\[data-whatsapp="producto"\]\)\s*\[data-whatsapp="general"\]\s*\{\s*display:\s*none/);
  });

  it("next.config.ts no menciona dominios de WhatsApp ni de NovuChat (el enlace es navegación, no requiere CSP)", () => {
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(config).not.toMatch(/wa\.me|whatsapp|novuchat/i);
  });
});
