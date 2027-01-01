import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Configuración del servidor, validada con zod y leída de forma diferida:
 * nunca se evalúa durante `next build`, solo al atender solicitudes, para que la
 * misma imagen de contenedor sirva en staging y producción con distintas variables.
 */

const booleano = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const metodoEnvio = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  label: z.string().min(1).max(160),
  priceUsd: z.number().min(0).max(1000),
});

export type MetodoEnvio = z.infer<typeof metodoEnvio>;

const ENVIOS_POR_DEFECTO: MetodoEnvio[] = [
  { id: "recojo", label: "Recojo en tienda — Calle Claudio Aliaga 1231, San Miguel, La Paz", priceUsd: 0 },
  { id: "la-paz", label: "Envío dentro de la ciudad de La Paz", priceUsd: 5 },
  { id: "nacional", label: "Envío nacional por courier", priceUsd: 15 },
];

const esquema = z
  .object({
    APP_ENV: z.enum(["local", "staging", "production"]).default("local"),
    SITE_URL: z.url().default("http://localhost:3000"),

    COMMERCE_PROVIDER: z.enum(["seed", "odoo"]).default("seed"),
    ODOO_URL: z.url().optional(),
    ODOO_DB: z.string().min(1).optional(),
    ODOO_API_KEY: z.string().min(16).optional(),
    ODOO_LOGIN: z.string().min(1).optional(),
    ODOO_PROTOCOL: z.enum(["json2", "jsonrpc"]).default("json2"),
    ODOO_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
    ODOO_COMPANY_ID: z.coerce.number().int().positive().optional(),
    ODOO_PRICELIST_ID: z.coerce.number().int().positive().optional(),
    ODOO_CATEGORY_MODEL: z.enum(["product.category", "product.public.category"]).default("product.category"),
    ODOO_CATEGORY_ROOT_ID: z.coerce.number().int().positive().optional(),
    ODOO_PUBLISHED_FIELD: z.string().regex(/^[a-z_]+$/).optional(),
    ODOO_TRACK_STOCK: booleano,
    ODOO_EXTRA_IMAGES: booleano,
    ODOO_SHIPPING_PRODUCT_ID: z.coerce.number().int().positive().optional(),
    ODOO_LEAD_MODEL: z.string().regex(/^[a-z_.]+$/).default("crm.lead"),

    EXCHANGE_RATE_SOURCE: z.enum(["fixed", "odoo"]).optional(),
    EXCHANGE_RATE_USD_BOB: z.coerce.number().positive().default(6.96),
    // Antigüedad máxima (días) de la tasa de Odoo; pasada, no se cobra en BOB (docs/INTEGRACION-ODOO.md §2.2).
    EXCHANGE_RATE_MAX_AGE_DAYS: z.coerce.number().int().min(0).max(14).default(4),

    PAYMENT_PROVIDER: z.enum(["mock", "manejoqr"]).default("mock"),
    PAYMENTS_ALLOW_MOCK_IN_PRODUCTION: booleano,
    PAYMENT_QR_EXPIRY_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
    PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
    MANEJOQR_API_URL: z.url().optional(),
    MANEJOQR_API_TOKEN: z.string().min(32).optional(),
    MANEJOQR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    MANEJOQR_MAX_QR_POR_HORA: z.coerce.number().int().min(1).max(500).default(40),

    /** Cobro con tarjeta: vacío = apagado. Lo demás de Libélula solo se valida si está encendido. */
    CARD_PAYMENT_PROVIDER: z.enum(["libelula"]).optional(),
    LIBELULA_APPKEY: z.string().optional(),
    LIBELULA_AVISO_SECRETO: z.string().optional(),
    LIBELULA_MODO: z.string().optional(),
    LIBELULA_APPKEY_SHA256: z.string().optional(),

    ORDER_TOKEN_SECRET: z.string().min(32).optional(),
    /** Días de validez del enlace de un pedido (token con vencimiento firmado). */
    ORDER_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    REVALIDATE_SECRET: z.string().min(32).optional(),
    /** Tarea diaria: audiencia y cuenta de servicio del token de Cloud Scheduler. Sin las dos, la ruta no existe. */
    TAREAS_AUDIENCIA: z.url().optional(),
    TAREAS_CUENTA: z.email().optional(),
    /** Dirección de aviso del vigilante externo (Healthchecks.io). Es un secreto. */
    VIGILANTE_URL: z.url({ protocol: /^https$/ }).optional(),
    /** Anula cada día los pedidos web sin pagar (`lib/tareas/limpieza.ts`). Apagada por omisión. */
    LIMPIEZA_PEDIDOS: booleano,
    /** Pedidos web sin pagar creados en la última hora; al alcanzarlos no se admiten más. No se puede apagar. */
    MAX_PEDIDOS_PENDIENTES_POR_HORA: z.coerce.number().int().min(1).max(500).default(40),
    /** Proxies propios delante de Cloud Run (Firebase Hosting, balanceador) para el límite por IP. */
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
    /** Cloudflare Turnstile (anti-bot en el pago): las dos claves o ninguna. */
    TURNSTILE_SITE_KEY: z.string().regex(/^[\w-]{10,100}$/).optional(),
    TURNSTILE_SECRET_KEY: z.string().regex(/^[\w-]{20,200}$/).optional(),
    /** Salida de emergencia: vender en producción sin anti-bot, p. ej. si Cloudflare está caído.
     * Hay que retirar también las dos claves: si siguen cargadas, el anti-bot se sigue exigiendo. */
    TURNSTILE_DISABLED_IN_PRODUCTION: booleano,
    SHIPPING_METHODS: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (!v) return ENVIOS_POR_DEFECTO;
        try {
          return z.array(metodoEnvio).min(1).parse(JSON.parse(v));
        } catch {
          ctx.addIssue({ code: "custom", message: "SHIPPING_METHODS no es un JSON válido de métodos de envío" });
          return z.NEVER;
        }
      }),
  })
  .superRefine((c, ctx) => {
    if (c.COMMERCE_PROVIDER === "odoo") {
      for (const k of ["ODOO_URL", "ODOO_DB", "ODOO_API_KEY"] as const) {
        if (!c[k]) ctx.addIssue({ code: "custom", path: [k], message: `${k} es obligatorio con COMMERCE_PROVIDER=odoo` });
      }
      if (c.ODOO_PROTOCOL === "jsonrpc" && !c.ODOO_LOGIN) {
        ctx.addIssue({ code: "custom", path: ["ODOO_LOGIN"], message: "ODOO_LOGIN es obligatorio con ODOO_PROTOCOL=jsonrpc" });
      }
    }
    if (Boolean(c.TURNSTILE_SITE_KEY) !== Boolean(c.TURNSTILE_SECRET_KEY)) {
      ctx.addIssue({ code: "custom", path: ["TURNSTILE_SECRET_KEY"], message: "TURNSTILE_SITE_KEY y TURNSTILE_SECRET_KEY van juntas" });
    }
    if (c.APP_ENV === "production" && !c.TURNSTILE_SECRET_KEY && !c.TURNSTILE_DISABLED_IN_PRODUCTION) {
      ctx.addIssue({
        code: "custom",
        path: ["TURNSTILE_SECRET_KEY"],
        message: "El anti-bot es obligatorio en producción (TURNSTILE_DISABLED_IN_PRODUCTION=true solo en una emergencia)",
      });
    }
    // Las claves públicas de prueba de Cloudflare aprueban a cualquiera.
    if (c.APP_ENV === "production" && [c.TURNSTILE_SITE_KEY, c.TURNSTILE_SECRET_KEY].some((k) => k && /^[123]x0{10,}/.test(k))) {
      ctx.addIssue({ code: "custom", path: ["TURNSTILE_SECRET_KEY"], message: "Las claves de prueba de Turnstile están prohibidas en producción" });
    }
    if (c.PAYMENT_PROVIDER === "manejoqr") {
      for (const k of ["MANEJOQR_API_URL", "MANEJOQR_API_TOKEN", "PAYMENT_WEBHOOK_SECRET"] as const) {
        if (!c[k]) ctx.addIssue({ code: "custom", path: [k], message: `${k} es obligatorio con PAYMENT_PROVIDER=manejoqr` });
      }
      if (c.APP_ENV !== "local" && c.MANEJOQR_API_URL && !c.MANEJOQR_API_URL.startsWith("https://")) {
        ctx.addIssue({ code: "custom", path: ["MANEJOQR_API_URL"], message: "MANEJOQR_API_URL debe usar https fuera de local" });
      }
    }
    if (c.CARD_PAYMENT_PROVIDER === "libelula") {
      const falta = (campo: string, message: string) => ctx.addIssue({ code: "custom", path: [campo], message });
      // La llave de pruebas y la real usan la misma dirección: confundirlas entrega pedidos sin cobrar o
      // cobra dinero de verdad fuera de producción (docs/PAGOS-TARJETA.md §8, C1).
      const modo = c.APP_ENV === "production" ? "real" : "pruebas";
      if (c.LIBELULA_MODO !== modo) falta("LIBELULA_MODO", `Debe ser «${modo}» en este ambiente`);
      if (!c.LIBELULA_APPKEY) falta("LIBELULA_APPKEY", "Es obligatoria con CARD_PAYMENT_PROVIDER=libelula");
      else if (createHash("sha256").update(c.LIBELULA_APPKEY).digest("hex") !== c.LIBELULA_APPKEY_SHA256?.toLowerCase()) {
        falta("LIBELULA_APPKEY_SHA256", "No es la huella SHA-256 de la llave cargada");
      }
      if ((c.LIBELULA_AVISO_SECRETO?.length ?? 0) < 32) falta("LIBELULA_AVISO_SECRETO", "Debe tener al menos 32 caracteres");
      else if (c.LIBELULA_AVISO_SECRETO === c.PAYMENT_WEBHOOK_SECRET) falta("LIBELULA_AVISO_SECRETO", "Debe ser distinto de PAYMENT_WEBHOOK_SECRET");
      if (!c.SITE_URL.startsWith("https://")) falta("SITE_URL", "Debe usar https para cobrar con tarjeta");
    }
    if (c.APP_ENV !== "local" && !c.ORDER_TOKEN_SECRET) {
      ctx.addIssue({ code: "custom", path: ["ORDER_TOKEN_SECRET"], message: "ORDER_TOKEN_SECRET es obligatorio fuera de local" });
    }
    // Con el tipo de cambio flotante del BCB una tasa fija cobraría mal: en producción la tasa viene de Odoo.
    if (c.APP_ENV === "production" && (c.EXCHANGE_RATE_SOURCE ?? (c.COMMERCE_PROVIDER === "odoo" ? "odoo" : "fixed")) === "fixed") {
      ctx.addIssue({
        code: "custom",
        path: ["EXCHANGE_RATE_SOURCE"],
        message: "La tasa fija está prohibida en producción: use COMMERCE_PROVIDER=odoo con EXCHANGE_RATE_SOURCE=odoo",
      });
    }
    if (c.APP_ENV === "production" && c.PAYMENT_PROVIDER === "mock" && !c.PAYMENTS_ALLOW_MOCK_IN_PRODUCTION) {
      ctx.addIssue({
        code: "custom",
        path: ["PAYMENT_PROVIDER"],
        message: "El proveedor de pagos simulado está prohibido en producción (PAYMENTS_ALLOW_MOCK_IN_PRODUCTION=true para forzarlo)",
      });
    }
  });

export type Config = z.infer<typeof esquema> & { exchangeRateSource: "fixed" | "odoo"; orderTokenSecret: string };

let cache: Config | null = null;

/** Construye la configuración a partir de un objeto de entorno (exportado para pruebas). */
export function construirConfig(env: Record<string, string | undefined>): Config {
  // Una variable definida pero vacía equivale a no definida (Cloud Run y .env lo producen a menudo).
  const limpio = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const r = esquema.safeParse(limpio);
  if (!r.success) {
    const detalle = r.error.issues.map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`).join("; ");
    throw new Error(`Configuración inválida: ${detalle}`);
  }
  const c = r.data;
  return {
    ...c,
    exchangeRateSource: c.EXCHANGE_RATE_SOURCE ?? (c.COMMERCE_PROVIDER === "odoo" ? "odoo" : "fixed"),
    // Solo en local se admite un secreto de desarrollo; fuera de local la validación lo exige.
    orderTokenSecret: c.ORDER_TOKEN_SECRET ?? "solo-desarrollo-local-no-usar-en-otros-ambientes",
  };
}

export function getConfig(): Config {
  if (!cache) cache = construirConfig(process.env);
  return cache;
}

/** Solo para pruebas. */
export function reiniciarConfig() {
  cache = null;
}
