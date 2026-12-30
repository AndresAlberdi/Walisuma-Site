# Sitio web de Walisuma — relevo de la sesión local (staging)

> **CASO:** Walisuma (walisuma.bo). Es la instancia sobre la que se trabaja; su
> configuración vive en `.devsecops.yml`, `.env.example` y `lib/content/`.
> Relevo escrito el 20/12/2026 a pedido de Andres (vía FinOps Sesión Principal);
> actualizado el 23/12/2026.
> Sin secretos ni valores: solo dónde viven.

Eres la sesión local dedicada al sitio de exposición y venta de Walisuma
(Next.js 16 en Cloud Run). El staging ya está en línea; este relevo te deja el
estado exacto para continuar. No se rediscute lo ya decidido (sección 3).

Lee primero, en este orden: `CLAUDE.md` entero, este archivo, `.devsecops.yml`,
y después:
- `docs/ARQUITECTURA.md` (v1.1; §5 «Abuso» describe el límite de intentos).
- `docs/DESPLIEGUE-GCP.md`, `docs/PAGOS-QR.md`, `docs/INTEGRACION-ODOO.md`.
- `~/Descargas/traspaso-staging-local.md`: el encargo original (solo staging).

Hay copia de este archivo en `~/CLAUDE_DESCARGAS/`.

## 1. Estado real, con evidencia

### Verificado por esta sesión
- **Staging en línea y publicado.** Servicio `walisuma-site` en Cloud Run; la URL
  está en `.devsecops.yml`. `/health/` devuelve la revisión y el commit en curso:
  compruébelo al empezar.
- **Fusionado en `main`** (repositorio `AndresAlberdi/Walisuma-Site`):
  - PR 6 (`16ac0de`): URL real de staging en `.devsecops.yml`.
  - PR 7 (`92fdf47`): `infra/gcp/bootstrap-gcp.sh` v1.1, ya no rota secretos ni
    reemplaza la imagen si falla una consulta a GCP.
  - PR 8 (`7a2943f`): memoria de imágenes. `next.config.ts` (solo WebP, anchos
    hasta 1920, caché de 64 MiB) y `Dockerfile` (`MALLOC_ARENA_MAX=2`,
    `VIPS_CONCURRENCY=1`). Medido en local con 512 MB y 80 concurrentes: sirvió
    625/625 fotos en 3 corridas con pico de 52–54 %.
  - PR 9 (`ed9d7b7`): límite de intentos por el último valor de
    `X-Forwarded-For`, IPv6 por /64. Probado en staging el 19/12.
  - PR 10 (`57ba0f2`): este relevo.
  - PR 11 (`2b8c555`, 22/12): Next.js 16.5.1 → 16.5.3. Corrige 5 avisos altos
    publicados el 15/12 (dos tumban el optimizador de imágenes). Comprobado en
    staging: salud, fotos en WebP con sus cabeceras, portada, tienda y búsqueda.
  - PR 16 (`e6ab6b8`, 23/12): texto gris `#7a7a7a` → `#707070` (tono elegido por
    Andres) y `tests/contraste.test.ts`. Comprobado en staging: la hoja de
    estilos publicada trae el tono nuevo.
  - PR 17 (`bd43eb6`, 23/12): workflows idénticos a las plantillas del estándar
    y Checkov 3.4.14 en el CI y en local. Reemplazó al PR 13 de Dependabot.
  - PR 14 (`5c10b50`, 23/12): la IPv4 mapeada en IPv6 cuenta como IPv4, la IPv4
    punteada final ocupa dos grupos y se descarta el identificador de zona.
  - PR 15 (`bd29350`, 23/12): bootstrap v1.2. La simulación con Odoo no pide la
    clave; un secreto sin versiones recibe la primera; uno vigente nunca se rota.
- **Cada PR del 22 y 23/12** pasó revisión de un agente que no lo escribió (y de
  seguridad en el 14, 15 y 17), con pruebas alteradas a propósito para confirmar
  que fallan cuando deben.
- **Protecciones de GitHub:** PR obligatorio, 1 aprobación, rama al día, squash.

### No verificado o con límites conocidos
- **Publicación en staging de los PR 17, 14 y 15:** fusionados; su despliegue no
  se comprobó uno por uno. Compare `/health/` con `git log -1 origin/main`.
- **Memoria con Next 16.5.3:** no se repitió la prueba de 80 concurrentes.
- **Contraste:** verificado por cálculo y en la hoja publicada, no a ojo en cada
  página. Fuera de la prueba: gris sobre `arena` (4,27) y sobre `cafe-100` sin
  transparencia (4,12), que hoy no llevan texto; `text-white/50` en
  `components/Pie.tsx:35` (4,29, defecto anterior).
- **ZAP es intermitente con una sola instancia** (`maxScale=1`): Cloud Run
  responde 429 mientras escala; el reintento pasa.
- **Límite de intentos con dominio propio:** con un balanceador delante, el
  último valor de `X-Forwarded-For` pasa a ser el del balanceador y todos
  compartirían un cupo. Antes de asignar walisuma.bo: hacer configurable el
  número de proxies confiables y probar en staging con dos clientes.
- **Bootstrap contra GCP real:** la v1.2 solo corrió con el gcloud falso. Sin
  `--si` y sin terminal, la confirmación inicial sale sin mensaje (defecto anterior).
- **`github/codeql-action` 4.39.6** sigue en el rango de un aviso alto que no
  aplica aquí (no se usan sus entradas afectadas); subirá cuando el estándar lo fije.
- **Producción no existe.** El Environment `production` está creado desde el
  16/12/2026 (revisor AndresAlberdi, solo tags de versión), sin secretos ni
  variables. No hay tag `v*` ni proyecto de producción (`docs/HOSTING-WALISUMA.md`).
- **Todo lo de NovuSitios** (sección 5) es informe de su sesión, no verificado aquí.

## 2. Pendientes, con dueño y fecha

| Pendiente | Dueño | Fecha |
|---|---|---|
| Proveedor de QR real (`lib/config.ts` solo admite `mock`; bloquea producción) | Andres decide proveedor; sesión del sitio implementa | Sin fecha: antes de producción |
| Conectar el Odoo real (`COMMERCE_PROVIDER=odoo`) | Sesión del sitio, con credenciales de Walisuma | Sin fecha: antes de producción |
| Plazo de devolución (`lib/content/sitio.ts`) | Dato de Walisuma (Silvana) | Sin fecha |
| Proxies confiables configurables y prueba con dos clientes | Sesión del sitio | Antes de asignar walisuma.bo |
| Secretos y variables del Environment `production` (ya creado, con revisor) | Andres autoriza | Antes de producción |
| PR 12 de Dependabot (Tailwind y ESLint, desarrollo): fusión autorizada el 23/12 si su CI queda en verde | Sesión del sitio | 23/12 |
| Subida planificada de Node (compilación, ejecución, `engines` y CI juntos); el PR 2 se cerró por subir solo la compilación | Sesión del sitio, si Andres lo pide | Sin fecha |
| `security-local.sh` 2.14 → 2.15 del estándar (solo comentarios) | Sesión del sitio | Sin fecha |
| ESLint analiza `coverage/` y da 2 advertencias | Sesión del sitio | Sin fecha |
| Avisar a SeguridadGeneral: fijar `codeql-action` 4.39.7 y un `ignore` de `checkov-action` en Dependabot | Sesión del sitio, por mensaje | Sin fecha |

## 3. Decisiones de Andres (no se rediscuten)

Del encargo original, textuales:
1. «Esta sesión es **solo staging**. No toque producción, no cree tags y no
   ejecute `deploy.sh prod`.»
2. «No crear ningún tag `v*` hasta que exista el Environment `production` con un
   revisor requerido.»
3. «En cada paso que cree o cambie algo en GCP o GitHub, muestre antes qué va a
   hacer y pida confirmación.»
4. «Nunca muestre ni pegue secretos en el chat ni en archivos versionados.»
5. «Ante cualquier fallo, diagnostique la causa raíz. No desactive controles ni
   agregue `continue-on-error`.»

Por botón, siempre la opción recomendada: protecciones de GitHub;
infraestructura GCP; WIF y permisos; desplegar staging; PR de la URL; corregir el
bootstrap; fusionar PR 6 y PR 7; preparar los PR de memoria y de límite de
intentos; fusionar PR 8 y PR 9 («Sí, si queda en verde (Recomendado)»).

Otras:
- «Crea una sesión para proceder al análisis que está en el adjunto»
  (`~/Descargas/CMS-IA-MULTITENANT.md`): de ahí nació la sesión de NovuSitios.
- El pedido de Silvana sobre el asistente de WhatsApp (19/12) **no es de este
  proyecto**: se entregó a «NovuChat Sesión Principal». La copia del documento
  está en `~/CLAUDE_DESCARGAS/WALISUMA_auditoria-y-plan-ajustes-asistente_2026-12-19.md`
  y contiene datos de clientas: no va a ningún repositorio.
- El repositorio es **público**: no subir el análisis del CMS ni datos de clientas.

## 4. PR abiertos y trabajo sin versionar

- **PR abiertos (23/12):** el 12 de Dependabot y el de esta actualización del
  relevo. Cerrados sin fusionar: 2 (Node 26), 3 y 4 (los reemplazó Dependabot)
  y 13 (lo reemplazó el 17).
- **Carpeta principal:** en `main`, limpia y al día. Sin `stash`.
- **Worktrees** (`.claude/worktrees/`, ignorados por git): todos con su rama ya
  fusionada; Andres autorizó borrarlos el 23/12. No guardan nada fuera de GitHub.
- **Sin versionar:** nada.
- **Temporales:** el scratchpad de la sesión tiene solo registros y copias de
  revisión ya reflejados en los PR. Nada que conservar.
- **Tablero de proyectos:** proyecto `walisuma-site` dado de alta el 23/12 con
  tres filas (staging, mantenimiento, producción).
- **Ficha:** `~/Claude-Proyectos/proyectos/walisuma-site.md`, creada el 22/12.

## 5. Sesión anidada: NovuSitios (CMS multitenant con IA)

Tiene carpeta, repositorio y staging propios (`~/NovuSitios`,
`aab1-website/novusitios`). Su relevo lo escribe ella; al 20/12 informó:
- Bloques 0 a 3 cerrados y publicados en su staging privado.
- Bloque 4 (aislamiento por comercio): plan entregado; **PR 23 abierto, revisado
  y en verde, sin fusionar**. Su primer paso al reanudar es el botón de fusión.
- Notas suyas en `~/CLAUDE_DESCARGAS/`: `NOVUSITIOS_relevo-pausa_2026-12-20.md`,
  `NOVUSITIOS_plan-bloque4-aislamiento_2026-12-20.md`,
  `NOVUSITIOS_comparacion-bloque3-ajuste_2026-12-20.md`.
- Sin respaldo: `~/NovuSitios/.referencia/` (se regenera con su herramienta).
- Lee esta carpeta en solo lectura y saca capturas de este staging.

Observaciones que esta sesión hizo a Andres sobre ella, sin resolver aquí: creó
ambientes de GitHub sin botón; su PR 7 hizo propietaria a la segunda cuenta;
cambió topes por su cuenta; omitió la revisión de seguridad en su PR 19.

## 6. Mensajes, monitoreos y tareas programadas

- **Mensajes sin responder:** ninguno (cola vacía el 20/12). El pedido de
  Silvana enviado a NovuChat Sesión Principal fue entregado; su atención la
  informa esa sesión.
- **Monitoreos y tareas programadas de esta sesión:** ninguno. No hay cron,
  reintentos ni vigilancia de CI. Auto-fix quedó **apagado** en los PR (la app
  no reconoce la cuenta como autora).
- **Lo que cuesta mientras siga encendido:** el servicio de staging en Cloud Run
  (una instancia como máximo; escala a cero sin tráfico) y Artifact Registry.
  Se apagan en el proyecto de staging de GCP; borrar pide botón de Andres.

## 7. Reclamos abiertos de Andres

Ninguno del sitio web en `~/.claude/reclamos-abiertos.md` al 20/12. Los que
nombran a Walisuma son del asistente de WhatsApp (NovuChat) y tienen otro dueño.

## Cómo trabajar
- Identidad: la sesión actúa con la cuenta autora; los PR se aprueban con la
  segunda cuenta mediante `GH_CONFIG_DIR` del proyecto. Nunca `gh auth switch`
  ni `gcloud config set`.
- Worktree y rama por cambio; nunca cambiar de rama en la carpeta principal.
- Andres autoriza con botón: fusionar, publicar, borrar, gastar, secretos e IAM.
- Los secretos viven en Secret Manager del proyecto de staging; nunca en el chat.
- Terminado es con evidencia en el staging real, no con el CI en verde.

## Lo que NO se hace ahora (y por qué)
- Producción, tags y `deploy.sh prod`: no autorizados.
- Pago simulado en producción: prohibido por `CLAUDE.md`.
- Cambios al asistente de WhatsApp: es de NovuChat.
