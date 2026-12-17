# syntax=docker/dockerfile:1
# =============================================================================
# Imagen de producción de walisuma.bo (Next.js standalone → Cloud Run)
# -----------------------------------------------------------------------------
# - Compilación en Debian 12 (glibc 2.36) y runtime distroless Debian 13 (glibc
#   2.41): los binarios precompilados de sharp (@img/sharp-linux-x64, glibc >= 2.26)
#   son compatibles. Las etapas de compilación no llegan a la imagen final; Trivy
#   solo evalúa el runtime (la base distroless Debian 12 tenía libc6/libssl3 con
#   CVE HIGH/CRITICAL corregidas; la Debian 13 está limpia al 2026-12-15).
# - Runtime distroless sin shell ni gestor de paquetes, usuario sin privilegios.
# - Sin secretos en la imagen: la configuración llega en tiempo de ejecución
#   (variables de Cloud Run y Secret Manager). La misma imagen sirve a staging y
#   a producción.
# - Bases fijadas por digest; Dependabot (ecosistema docker) propone las
#   actualizaciones.
# =============================================================================

FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS dependencias
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: ningún paquete ejecuta código durante la instalación (sharp
# usa binarios precompilados por plataforma, no requiere scripts).
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS compilacion
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencias /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
WORKDIR /app
# MALLOC_ARENA_MAX: sin él, glibc retiene la memoria que usa sharp al convertir fotos y el
# contenedor supera los 512 MiB de Cloud Run bajo carga.
# VIPS_CONCURRENCY: sharp limita cada foto a 1 hilo solo si MALLOC_ARENA_MAX no está definida;
# al definirla hay que fijar el límite aquí, o usaría un hilo por cada núcleo que vea.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    MALLOC_ARENA_MAX=2 \
    VIPS_CONCURRENCY=1 \
    PORT=8080 \
    HOSTNAME=0.0.0.0
COPY --from=compilacion --chown=nonroot:nonroot /app/.next/standalone ./
COPY --from=compilacion --chown=nonroot:nonroot /app/.next/static ./.next/static
COPY --from=compilacion --chown=nonroot:nonroot /app/public ./public
USER nonroot
EXPOSE 8080
# Cloud Run ignora HEALTHCHECK (usa sus propias sondas); sirve para docker/compose.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:8080/health/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["server.js"]
