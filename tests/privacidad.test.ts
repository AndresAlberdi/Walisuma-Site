import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Privacidad from "@/app/politica-de-privacidad/page";
import { SeedCommerceProvider } from "@/lib/commerce/seed-provider";
import { CONTACTO, PRIVACIDAD } from "@/lib/content/sitio";

const original = { ...CONTACTO };
afterEach(() => {
  Object.assign(CONTACTO, original);
  vi.restoreAllMocks();
});

const html = () => renderToStaticMarkup(createElement(Privacidad));
const texto = () => PRIVACIDAD.secciones.flatMap((s) => [s.titulo, ...s.parrafos]).join(" ");

describe("política de privacidad", () => {
  it("cubre lo que Meta y la ley piden: datos, finalidad, WhatsApp, terceros, derechos y eliminación", () => {
    const titulos = PRIVACIDAD.secciones.map((s) => s.titulo);
    expect(texto()).toMatch(/CI o NIT/);
    expect(texto()).toMatch(/cuando la pasarela lo exige, su nombre y correo electrónico/);
    expect(texto()).toMatch(/política de privacidad de Meta/);
    expect(texto()).not.toMatch(/«Eliminación de datos» como asunto/);
    for (const t of ["Qué datos recopilamos", "Para qué usamos sus datos", "Atención por WhatsApp", "Con quién compartimos sus datos", "Sus derechos", "Cómo solicitar la eliminación de sus datos"]) {
      expect(titulos).toContain(t);
    }
    expect(texto()).toMatch(/NovuChat/);
    expect(texto()).toMatch(/Meta Platforms/);
    expect(texto()).toMatch(/Ley 164/);
  });

  it("describe el almacenamiento real del navegador y niega lo que el sitio no usa", () => {
    expect(texto()).toMatch(/carrito de compras \(almacenamiento local\)/);
    expect(texto()).toMatch(/No usamos cookies de seguimiento, publicidad ni herramientas de analítica/);
  });

  it("el sitio no carga analítica ni píxeles, para que la política siga siendo cierta", () => {
    const fuentes = ["app", "components", "lib"].flatMap((d) =>
      readdirSync(join(process.cwd(), d), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.(tsx?|css)$/.test(f))
        .map((f) => readFileSync(join(process.cwd(), d, f), "utf8")),
    );
    for (const f of fuentes) expect(f).not.toMatch(/googletagmanager|gtag\(|fbq\(|connect\.facebook\.net|google-analytics|document\.cookie/i);
    // La CSP solo admite un origen externo, el anti-bot del pago, que la política declara.
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    const csp = config.match(/const CSP = \[([\s\S]*?)\]/)?.[1] ?? "";
    expect(csp).toMatch(/script-src 'self'/);
    expect(config).toContain('const TURNSTILE = "https://challenges.cloudflare.com";');
    expect(csp.match(/\$\{TURNSTILE\}/g)).toHaveLength(2);
    expect(texto()).toMatch(/Cloudflare Turnstile/);
    for (const directiva of ["script-src", "connect-src", "img-src", "frame-src"]) {
      const linea = csp.split("\n").find((l) => l.includes(directiva)) ?? "";
      expect(linea.replaceAll("${TURNSTILE}", "")).not.toMatch(/https?:|\*|\$\{(?!EVAL_DESARROLLO)/);
    }
  });

  it("sin razón social confirmada, nombra a Walisuma y no muestra un NIT vacío", () => {
    CONTACTO.razonSocial = "";
    CONTACTO.nit = "";
    const h = html();
    expect(h).toContain("Walisuma, con domicilio en");
    expect(h).not.toMatch(/Walisuma, NIT|, NIT ,/);
    expect(h).not.toContain(", NIT <");
    expect(h).toMatch(/href="\/contactenos\/?"/);
  });

  it("con los datos legales y el correo de privacidad, los muestra", () => {
    CONTACTO.razonSocial = "Empresa de Prueba S.R.L.";
    CONTACTO.nit = "1234567";
    CONTACTO.correoPrivacidad = "privacidad@example.com";
    const h = html();
    expect(h).toContain("Empresa de Prueba S.R.L., NIT 1234567, con domicilio en");
    expect(h).toContain('href="mailto:privacidad@example.com"');
  });

  it("muestra la fecha de actualización en español", () => {
    expect(html()).toContain("30 de diciembre de 2026");
  });

  it("está en el mapa del sitio, en el pie y en los formularios de contacto y de pago", () => {
    for (const archivo of ["app/sitemap.xml/route.ts", "components/Pie.tsx", "components/FormularioContacto.tsx", "components/carrito/FormularioPago.tsx"]) {
      expect(readFileSync(join(process.cwd(), archivo), "utf8")).toContain("/politica-de-privacidad/");
    }
  });
});

describe("registros sin datos personales", () => {
  it("el contacto en modo semilla no escribe el correo ni el nombre en el log", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await new SeedCommerceProvider({ EXCHANGE_RATE_USD_BOB: 6.96 }).createLead({
      name: "Persona Prueba",
      email: "persona@example.com",
      phone: "70000000",
      subject: "Consulta",
      message: "Mensaje de prueba",
    });
    const escrito = log.mock.calls.flat().join(" ");
    expect(escrito).toContain("Consulta");
    expect(escrito).not.toMatch(/persona@example\.com|Persona Prueba|70000000/);
  });
});
