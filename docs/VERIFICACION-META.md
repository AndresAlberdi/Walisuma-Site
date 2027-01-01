# Verificación de Walisuma como empresa en Meta

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 2026-12-30 | Versión inicial: decisiones, requisitos, preparación del sitio y procedimiento |

Esta guía acompaña la **verificación de la empresa** de Walisuma en Meta (portafolio comercial, antes «Business Manager»). Según la documentación de Meta a la fecha (verifíquela), la verificación permite operar WhatsApp a través de NovuChat con límites de mensajes mayores, aprobar el nombre visible del número y, más adelante, solicitar la cuenta oficial con insignia.

> **Antes de empezar.** Meta cambia los menús y los requisitos con frecuencia. Compruebe cada paso en el Centro de ayuda para empresas de Meta en el momento de hacerlo; esta guía describe el proceso vigente a diciembre de 2026 según fuentes secundarias.

## 1. Decisiones (responsable del proyecto, 30/12/2026)

| Tema | Decisión |
|---|---|
| Dueño de la cuenta de WhatsApp Business | **Portafolio comercial de Walisuma.** NovuChat entra como socio o proveedor de tecnología. Si Walisuma cambia de proveedor, conserva el número, la marca y el historial. |
| Documentos | Matrícula de Comercio (SEPREC), certificado de inscripción del NIT y testimonio de constitución. |
| Verificación del dominio | **Registro DNS TXT** en `walisuma.bo`: sobrevive a la migración del WordPress al sitio nuevo y no depende del código. |
| Preparación del sitio | Política de privacidad real e identificación legal (razón social y NIT) en el pie. |
| Alojamiento del sitio | **Firebase**, con la cuenta de Google Workspace de Walisuma. Los registros que pida Firebase para el dominio también se crean en el Cloudflare de Walisuma, junto al TXT de Meta, sin borrar los existentes. |
| Administración | Una misma persona de Walisuma administra Cloudflare y el portafolio de Meta; el responsable del proyecto la guía en vivo. |

## 2. Qué revisa Meta y cómo lo cubre Walisuma

Meta coteja **cuatro datos** entre el formulario, los documentos y el sitio web. Deben coincidir **letra por letra** (incluida la forma jurídica, p. ej. «S.R.L.»):

| Dato | Formulario de Meta | Documento | Sitio web |
|---|---|---|---|
| Nombre legal | Razón social | Matrícula SEPREC y NIT | Pie y política de privacidad (`CONTACTO.razonSocial`) |
| Dirección | Domicilio | Matrícula o NIT | Pie, Contáctenos y política (`CONTACTO.direccion`) |
| Teléfono | Teléfono de la empresa | Factura de servicio o registro, si figura | Contáctenos (`CONTACTO.telefonos`) |
| Sitio web | `walisuma.bo` | — | El dominio verificado por DNS |

Requisitos de los documentos: vigentes, legibles, completos (todas las páginas), con sello o firma de la entidad emisora y en un idioma que Meta admita (el español lo es). Un documento emitido por la propia empresa no se acepta.

### Riesgos detectados en el estado actual

1. **El dominio del correo no coincide con el del sitio.** El correo publicado es `@walisuma.org` y el sitio es `walisuma.bo`. Para confirmar por correo, Meta exige una dirección **del mismo dominio que el sitio declarado**. Confirme por **dominio** (recomendado; ver §4) o use un buzón `@walisuma.bo`: el DNS público muestra que `walisuma.bo` ya recibe correo en **Google Workspace** (registro MX `smtp.google.com`).
   - Además, al 30/12/2026 `walisuma.org` **no publica registro MX**: el correo publicado en el sitio podría no recibir mensajes. Envíele una prueba y, si rebota, cámbielo en `CONTACTO` por un buzón `@walisuma.bo`.
2. **La página de Facebook apunta a `walisuma.org`.** No impide la verificación, pero conviene que la página y el portafolio declaren el mismo sitio (`walisuma.bo`).
3. **Hasta este cambio, el sitio no tenía política de privacidad.** La URL `/privacy-policy/` heredada de WordPress contiene la política de **cambios y devoluciones**. La política de privacidad vive en `/politica-de-privacidad/`.
4. **`walisuma.bo` todavía sirve el WordPress.** La verificación por DNS no depende de eso ni de la migración a Firebase; por eso se eligió.

## 3. Preparación del sitio (este repositorio)

- `/politica-de-privacidad/`: describe el tratamiento que hace el código a la fecha (formularios hacia Odoo, incluido el CI/NIT de la factura; carrito en `localStorage`, QR en `sessionStorage`; registros de solicitudes del alojamiento; sin cookies de seguimiento ni analítica), la atención por WhatsApp con NovuChat y Meta, los terceros, los derechos y **cómo pedir la eliminación de datos** (Meta lo exige). `tests/privacidad.test.ts` falla si aparece código de analítica o píxeles en `app/`, `components/` o `lib/`, o si la CSP admite un origen externo distinto del anti-bot del pago (Cloudflare Turnstile); cualquier cambio en el tratamiento de datos exige actualizar el texto y la fecha.
- Pie: enlace a la política y, cuando se confirmen, **razón social y NIT** (`CONTACTO.razonSocial`, `CONTACTO.nit` en `lib/content/sitio.ts`). Vacíos, no se muestran: no se publica un dato legal sin confirmar.
- `CONTACTO.correoPrivacidad`: correo para privacidad y eliminación. Vacío, la política remite al formulario de contacto.
- El texto de la política es un **borrador técnico**: debe revisarlo quien asesore legalmente a Walisuma antes de producción.

## 4. Procedimiento

Los pasos 1 a 6 los hace **una persona de Walisuma con administración total del portafolio**. NovuChat y Claude no necesitan, ni deben recibir, la contraseña de Facebook de nadie.

1. **Portafolio comercial.** En `business.facebook.com`, confirmar que existe un portafolio a nombre de Walisuma y quién lo administra. Agregar **dos administradores** de Walisuma, cada uno con verificación en dos pasos, para no perder el acceso si una persona deja la empresa.
2. **Información de la empresa.** En *Configuración → Información del negocio*, cargar la razón social, la dirección, el teléfono y el sitio `https://walisuma.bo` **exactamente** como figuran en la Matrícula de Comercio.
3. **Dominio.** En *Configuración → Seguridad de marca → Dominios → Agregar*, escribir `walisuma.bo` (sin `www` ni `https://`) y elegir **registro DNS TXT**. Meta muestra un valor con la forma `facebook-domain-verification=…`.
4. **Registro DNS.** El DNS de `walisuma.bo` está en **Cloudflare** (servidores `gemma` y `weston.ns.cloudflare.com`, consultados el 30/12/2026). Quien tenga acceso a esa cuenta de Cloudflare entra a *walisuma.bo → DNS → Records → Add record* y crea un registro **TXT** con nombre `@` y, como contenido, el valor completo que dio Meta. Los registros TXT existentes (SPF y la verificación de Google) se dejan como están: un dominio admite varios. Cuando el registro se propague (de minutos a 72 horas), pulse *Verificar*. **No borre el registro después**: Meta puede volver a comprobarlo.
5. **Verificación de la empresa.** En *Centro de seguridad → Verificación de la empresa → Comenzar*:
   - elegir Bolivia y buscar o escribir los datos legales;
   - subir la **Matrícula de Comercio** como prueba del nombre legal, y el **NIT** si se pide prueba de dirección o de identificación tributaria;
   - confirmar la conexión con la empresa **por dominio** (ya verificado en el paso 4) o por teléfono.
6. **Esperar la resolución.** Suele tardar entre unos días y dos semanas. Si Meta rechaza, el aviso dice qué dato no coincidió: corregirlo en el portafolio (no en el documento) y volver a enviar.
7. **WhatsApp con NovuChat.** Con el portafolio verificado, NovuChat conecta el número `+591 76767529` a la cuenta de WhatsApp Business **del portafolio de Walisuma** mediante su registro integrado (*Embedded Signup*), y Walisuma lo acepta como socio. Configurar la **verificación en dos pasos del número** (PIN) y solicitar el **nombre visible** «Walisuma».
   - **Cuidado con el número.** Si hoy el `76767529` se usa en la aplicación WhatsApp Business de un teléfono, confirme con NovuChat si se conectará en modo de **coexistencia** (aplicación y API a la vez) o si migrará solo a la API. Una migración sin coexistencia deja de funcionar en el teléfono y puede perder el historial de chats.
8. **Cuenta oficial (insignia), opcional.** Según fuentes secundarias a la fecha (verifíquelo en el Centro de ayuda), después de unos 30 días en la plataforma, con el portafolio verificado y el nombre visible aprobado, se solicita desde el Administrador de WhatsApp. Meta la concede a marcas con presencia pública notable; no está garantizada.

## 5. Pendientes y responsables

| Pendiente | Responsable |
|---|---|
| Razón social y NIT exactos, y un correo para privacidad (`@walisuma.bo`, imprescindible antes de producción para que la eliminación de datos sea ejecutable) | Responsable de Walisuma, a través del responsable del proyecto |
| Revisión legal del texto de la política de privacidad | Asesor legal de Walisuma |
| Crear el registro TXT en la cuenta de Cloudflare de `walisuma.bo` | Administración de la cuenta de Cloudflare de Walisuma (coordinar con el equipo de alojamiento) |
| Comprobar si `prodriguez@walisuma.org` recibe correo (sin MX) | Walisuma |
| Administradores del portafolio de Walisuma y pasos 1 a 6 | Walisuma |
| Conexión del número y del nombre visible (paso 7) | NovuChat, con Walisuma como dueña |
| Aviso de privacidad en el checkout (`components/carrito/FormularioPago.tsx`) | Equipo del flujo de pago (archivo compartido) |
