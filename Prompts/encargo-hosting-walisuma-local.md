# Encargo para la sesión local: producción de walisuma.bo en la cuenta de Walisuma

> Lo prepara la sesión del frente 3 (hosting) el 29/12/2026. No contiene secretos
> ni identificadores reales: los entrega Walisuma (checklist §11 de
> `docs/HOSTING-WALISUMA.md`) y se escriben solo en la terminal, nunca en el
> repositorio ni en el chat.

Lea primero `CLAUDE.md` completo, `Prompts/relevo-sitio-walisuma.md` y
`docs/HOSTING-WALISUMA.md` (contiene las decisiones D1 a D6 de Andres, que no
se rediscuten).

## Precondiciones (no empiece sin ellas)
- Checklist del cliente (§11) entregado: organización, cuenta de facturación,
  proyecto de producción vinculado, grupo operador y acceso al DNS.
- PR de la fase 1 fusionado: D6 (anti-bot, tope de órdenes y limpieza en Odoo),
  proxies de confianza probados con dos clientes y con un `X-Forwarded-For`
  falsificado, `firebase.json` con cabeceras, y `.devsecops.yml` con el ID real
  del proyecto.
- `run.managed.requireInvokerIam` sin activar en el proyecto de producción
  (§4.4), comprobado por el administrador de Walisuma.
- Versión del estándar con `copiar_imagen` y `hosting_entrada` adoptada (§10).
- Proveedor de pago real y Odoo real listos (relevo, §2).

## Pasos (cada uno con un botón de Andres; muestre antes el comando)
1. `infra/gcp/bootstrap-gcp.sh … --simular` con los valores del §12, ejecutado
   por el administrador de Walisuma o con su cuenta. Muestre el plan.
2. El mismo comando sin `--simular`. La clave de Odoo la teclea quien la tenga,
   sin eco. Nunca `--si` sin que Andres lo pida.
3. Firebase añadido al proyecto (§9, paso 3 bis) y después `setup-oidc-gcp.sh --ambiente prod --modo A` (§5), **sin** `--sin-firebase`.
   Cargue cada valor donde indica el §5 del plan, con `CLOUD_RUN_SA_PROD` y
   `CLOUD_RUN_SECRETS` en el Environment `production`.
   Después, retire `roles/firebaserules.admin` de `deploy-production@`.
4. PAM, retiro del owner del creador y alertas (§4.1 y §4.2). Compruebe con los
   comandos de `docs/DESPLIEGUE-GCP.md` §7 (CR-01, CR-05, CR-08 y AR-02) y los
   de GCP-02 y GCP-03 (03-hardening-por-nube.md §1.1), y también lo heredado:
   `gcloud projects get-ancestors-iam-policy <proyecto>`. Nadie con owner o
   editor permanente y ninguna clave de SA.
5. Desde staging, con una cuenta de prueba del grupo operador, verifique que
   `update-traffic` funciona sin `actAs` (§4.3) e informe el resultado real.
   Verifique también lo pendiente del §4.4 (principales WIF y
   `resourceLocations`).
6. Pase a producción solo con `/pase-a-produccion` y el «sí» de Andres.
7. Dominio (§9, pasos 7 y 8): TTL a 300 s el día anterior y, en la ventana
   acordada, los registros que muestre Firebase Hosting.

## Lo que NO se hace
- `deploy.sh prod`, `--forzar` o aprobar un Environment.
- Copiar secretos desde el staging de NovuChat.
- Conceder owner o editor permanentes, o roles a usuarios sueltos.
- Borrar los proyectos de NovuChat sin el botón de Andres (fase 2).
