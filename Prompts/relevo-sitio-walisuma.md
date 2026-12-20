# Sitio web de Walisuma — relevo de la sesión local (staging)

> **CASO:** Walisuma (walisuma.bo). Es la instancia sobre la que se trabaja; su
> configuración vive en `.devsecops.yml`, `.env.example` y `lib/content/`.
> Relevo escrito el 20/12/2026 a pedido de Andres (vía FinOps Sesión Principal).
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
- **Staging en línea y publicado.** Servicio `walisuma-site` en Cloud Run,
  revisión `walisuma-site-00008-svb`, commit `ed9d7b7`. La URL está en
  `.devsecops.yml`. `/health/` respondió 200 el 20/12/2026.
- **Fusionado y publicado en staging** (repositorio `AndresAlberdi/Walisuma-Site`):
  - PR 6 (`16ac0de`): URL real de staging en `.devsecops.yml`.
  - PR 7 (`92fdf47`): `infra/gcp/bootstrap-gcp.sh` v1.1, ya no rota secretos ni
    reemplaza la imagen si falla una consulta a GCP; `tests/bootstrap-gcp.test.ts`.
  - PR 8 (`7a2943f`): memoria de imágenes. `next.config.ts` (solo WebP, anchos
    hasta 1920, caché de 64 MiB) y `Dockerfile` (`MALLOC_ARENA_MAX=2`,
    `VIPS_CONCURRENCY=1`). Medido en local con 512 MB y 80 concurrentes: `main`
    anterior moría por falta de memoria a los ~7 s; la imagen nueva sirvió
    625/625 fotos en 3 corridas con pico de 52–54 %. En staging: pipeline en
    verde y revisión sin reinicios.
  - PR 9 (`ed9d7b7`): límite de intentos. `lib/security/rate-limit.ts` toma el
    último valor de `X-Forwarded-For` y agrupa IPv6 por /64. Probado en staging:
    con cabecera falsa distinta, 6 respuestas 422 y luego 429; un segundo
    visitante por IPv6 tuvo su cupo propio.
- **Pipeline `ci-multicloud.yml`:** verde en PR 8 y PR 9 (ZAP sin fallos nuevos).
- **Protecciones de GitHub:** PR obligatorio, 1 aprobación, rama al día, squash.
- **Suites al fusionar:** 64/64 y 67/67 pruebas, ESLint y `tsc` sin errores,
  `./security-local.sh` aprobado, gitleaks sin hallazgos.

### No verificado o con límites conocidos
- **ZAP es intermitente con una sola instancia** (`maxScale=1`): el primer
  intento del PR 9 falló por 8 respuestas 429 de Cloud Run mientras escalaba; el
  reintento pasó. Puede repetirse.
- **Límite de intentos con dominio propio:** falta repetir la prueba cuando se
  asigne walisuma.bo (cambia la cadena de proxies).
- **`redIPv6`:** formas raras de IPv4 embebida (`::ffff:c857:101`,
  `::200.87.1.1`) caen todas en un mismo grupo. Riesgo bajo, sin corregir.
- **Producción no existe.** No hay Environment `production`, ni tag `v*`, ni
  proyecto de producción. Nada de esto se tocó.
- **Todo lo de NovuSitios** (sección 5) es informe de su sesión, no verificado aquí.

## 2. Pendientes, con dueño y fecha

| Pendiente | Dueño | Fecha |
|---|---|---|
| Proveedor de QR real (`lib/config.ts` solo admite `mock`; bloquea producción) | Andres decide proveedor; sesión del sitio implementa | Sin fecha: antes de producción |
| Conectar el Odoo real (`COMMERCE_PROVIDER=odoo`) | Sesión del sitio, con credenciales de Walisuma | Sin fecha: antes de producción |
| Plazo de devolución (`lib/content/sitio.ts:261`) | Dato de Walisuma (Silvana) | Sin fecha |
| Contraste del gris `#7a7a7a` | Sesión del sitio | Sin fecha |
| Detalles del bootstrap (`--con-odoo --simular`, secreto sin versiones) | Sesión del sitio | Sin fecha |
| PR 2, 3 y 4 de Dependabot abiertos sin revisar | Sesión del sitio; fusión con botón de Andres | Sin fecha |
| Limpiar 4 worktrees y ramas ya fusionadas | Sesión del sitio; borrar pide botón | Sin fecha |
| Traer `ed9d7b7` a la carpeta principal (`git merge --ff-only origin/main`) | Sesión del sitio | Al reanudar |
| Fila del Tablero de proyectos y ficha en `~/Claude-Proyectos/proyectos/` | Sesión del sitio; escribir el Tablero pide botón | Sin fecha |
| Environment `production` con revisor, antes de cualquier tag | Andres autoriza | Antes de producción |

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

- **PR abiertos:** solo los 3 de Dependabot (2, 3 y 4). Ninguno de esta sesión.
- **`git status` (20/12):** carpeta principal en `main` (`7a2943f`), limpia y
  una confirmación detrás de `origin/main`. Sin `stash`.
- **Worktrees** (`.claude/worktrees/`, ignorados por git): `url-staging`,
  `fix-bootstrap`, `memoria-imagenes`, `limite-intentos`. Los cuatro limpios y
  con su rama ya fusionada: no guardan nada que no esté en GitHub.
- **Sin versionar:** nada.
- **Temporales:** el scratchpad de la sesión (39 MB) tiene solo registros y
  copias de revisión ya reflejados en los PR. Nada que conservar.
- **Imágenes Docker de prueba:** borradas.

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
