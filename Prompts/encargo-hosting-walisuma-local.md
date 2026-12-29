# Encargo para la sesión local: producción de walisuma.bo en la cuenta de Walisuma

> Lo prepara la sesión del frente 3 (hosting) el 29/12/2026. No contiene secretos
> ni identificadores reales: los entrega Walisuma (checklist §11 de
> `docs/HOSTING-WALISUMA.md`) y se escriben solo en la terminal, nunca en el
> repositorio ni en el chat.

Lea primero `CLAUDE.md` completo, `Prompts/relevo-sitio-walisuma.md` y
`docs/HOSTING-WALISUMA.md` (contiene las decisiones D1 a D5 de Andres, que no
se rediscuten).

## Precondiciones (no empiece sin ellas)
- Checklist del cliente (§11) entregado: organización, cuenta de facturación,
  proyecto de producción vinculado, grupo operador y acceso al DNS.
- PR de la fase 1 fusionado (proxies de confianza probados con dos clientes,
  `firebase.json`, `.devsecops.yml` con el ID real del proyecto).
- Proveedor de pago real y Odoo real listos (relevo, §2).

## Pasos (cada uno con un botón de Andres; muestre antes el comando)
1. `infra/gcp/bootstrap-gcp.sh … --simular` con los valores del §12, ejecutado
   por el administrador de Walisuma o con su cuenta. Muestre el plan.
2. El mismo comando sin `--simular`. La clave de Odoo la teclea quien la tenga,
   sin eco. Nunca `--si` sin que Andres lo pida.
3. `setup-oidc-gcp.sh --ambiente prod --modo A` (§5), **sin** `--sin-firebase`.
   Cargue los valores en el Environment `production`, no en el repositorio.
4. Compruebe con los comandos de `docs/DESPLIEGUE-GCP.md` §7 (CR-01, CR-05,
   CR-08 y AR-02) y los de GCP-02 y GCP-03 (03-hardening-por-nube.md §1.1):
   nadie con owner o editor permanente y ninguna clave de SA.
5. Desde staging, con una cuenta de prueba del grupo operador, verifique que
   `update-traffic` funciona sin `actAs` (§4.3) e informe el resultado real.
6. Pase a producción solo con `/pase-a-produccion` y el «sí» de Andres.
7. Dominio (§9, pasos 7 y 8): TTL a 300 s el día anterior y, en la ventana
   acordada, los registros que muestre Firebase Hosting.

## Lo que NO se hace
- `deploy.sh prod`, `--forzar` o aprobar un Environment.
- Copiar secretos desde el staging de NovuChat.
- Conceder owner o editor permanentes, o roles a usuarios sueltos.
- Borrar los proyectos de NovuChat sin el botón de Andres (fase 2).
