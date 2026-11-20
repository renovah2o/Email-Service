# RenovaH2O Mail

Correo web privado para `renovah2o.com`. Usa Resend Inboxes para guardar conversaciones y enviar/responder mensajes, y Cloudflare Email Routing para mantener una copia en Gmail.

> **Estado:** primera versión de la aplicación guardada en GitHub. Todavía no está publicada ni recibe el correo real del dominio. La regla actual de Cloudflare sigue enviando todos los mensajes a Gmail.

## Cuentas

- `info@renovah2o.com` — clientes y consultas generales.
- `estimaciones@renovah2o.com` — solicitudes de estimaciones.
- `ordenes@renovah2o.com` — órdenes y facturación.

Los identificadores y direcciones técnicas de Resend están en `src/index.js` y `wrangler.jsonc`.

## Cómo funcionará

1. Cloudflare Email Routing recibe los mensajes del dominio.
2. Un Worker reenvía una copia a `renovah2o@gmail.com` y otra a la bandeja correspondiente de Resend.
3. La aplicación de `mail.renovah2o.com` consulta Resend desde el servidor y muestra las conversaciones.
4. Los mensajes nuevos y las respuestas salen por Resend, desde la dirección de la bandeja seleccionada.

No se necesita un VPS. El sitio y el procesamiento se ejecutan en Cloudflare Workers.

## Secretos que se configuran en Cloudflare

Después de desplegar el Worker, configura estos tres secretos en Cloudflare > Workers & Pages > renovah2o-mail > Settings > Variables and Secrets:

- `RESEND_API_KEY`: una API key de Resend con acceso completo. La lectura y administración de Inbox threads requieren una clave de acceso completo; una clave limitada a envío no basta.
- `MAIL_APP_PASSWORD`: contraseña privada para abrir el sitio.
- `SESSION_SECRET`: cadena aleatoria larga para firmar las sesiones.

**Nunca** pongas estas claves en GitHub, en `wrangler.jsonc`, ni en el código del navegador. También puedes configurarlas desde la terminal con `npx wrangler secret put NOMBRE_DEL_SECRETO`.

## Publicar la aplicación

En una computadora con Node.js instalado:

1. Descarga o clona este repositorio.
2. En la carpeta del proyecto, ejecuta `npm install`.
3. Ejecuta `npx wrangler login` y autoriza tu cuenta de Cloudflare.
4. Crea los tres secretos indicados arriba.
5. Ejecuta `npm run deploy`.

La configuración de Wrangler prepara el subdominio `mail.renovah2o.com`.

## Activar la recepción en Cloudflare

Antes de cambiar el catch-all del dominio:

1. Verifica en Cloudflare las tres direcciones de recepción de Resend añadidas a Email Routing.
2. Publica el Worker y comprueba que `https://mail.renovah2o.com/api/health` responda correctamente.
3. En Cloudflare > Email Routing > Routing Rules, cambia la regla Catch-all para que envíe los mensajes al Worker `renovah2o-mail`.
4. Envía correos de prueba a las tres direcciones y confirma que llegan tanto a Gmail como a la bandeja de Resend.
5. Si las pruebas no salen bien, restaura la acción anterior de Catch-all: reenviar directamente a Gmail.

**No cambies los registros MX.** El MX actual de Cloudflare debe permanecer activo.

## Qué incluye esta versión

- Acceso privado con contraseña y sesión segura.
- Tres cuentas de correo.
- Bandejas de entrada, enviados, archivados, spam y papelera.
- Búsqueda de conversaciones.
- Lectura de mensajes en formato HTML aislado o texto.
- Redacción de nuevos correos.
- Respuestas y respuesta a todos.
- Interfaz adaptable a computadoras y móviles.
- Reenvío de entrada a Gmail y Resend desde el Worker.

La descarga de adjuntos, paginación avanzada, borradores visibles y controles multiusuario quedan para una siguiente iteración. Prueba el flujo con correos reales antes de considerarlo listo para producción.
