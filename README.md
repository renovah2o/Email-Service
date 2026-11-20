# RenovaH2O Mail

Aplicación privada de correo para el dominio `renovah2o.com`, usando Resend Inboxes para enviar y recibir, y Cloudflare Email Routing para mantener el reenvío actual a Gmail.

## Cuentas configuradas

- `info@renovah2o.com` — clientes y consultas generales.
- `estimaciones@renovah2o.com` — solicitudes de estimaciones.
- `ordenes@renovah2o.com` — órdenes y facturación.

Los identificadores y direcciones de recepción de Resend están en `src/index.js` y `wrangler.jsonc`.

## Componentes

- Cloudflare Worker: API privada, autenticación por contraseña y reenvío entrante.
- Cloudflare Workers Static Assets: interfaz web responsive.
- Resend Inboxes: almacenamiento de conversaciones, bandejas, borradores y respuestas.
- Cloudflare Email Routing: mantiene una copia en Gmail y deriva otra a Resend.

## Secretos requeridos

Configurar en Cloudflare Worker Secrets (no en GitHub):

- `RESEND_API_KEY`: API key de Resend con permisos completos de Inboxes.
- `MAIL_APP_PASSWORD`: contraseña privada para entrar al sitio.
- `SESSION_SECRET`: valor aleatorio largo para firmar las sesiones.

No guardar estos valores en archivos del repositorio ni enviarlos por el navegador.

## Configuración local

1. Instala Node.js y Wrangler.
2. Ejecuta `npm install -D wrangler`.
3. Añade los secretos con `npx wrangler secret put RESEND_API_KEY`, `MAIL_APP_PASSWORD` y `SESSION_SECRET`.
4. Ejecuta `npx wrangler dev`.

## Despliegue

Ejecuta `npx wrangler deploy`. Después conecta el Worker al subdominio `mail.renovah2o.com` desde Cloudflare.

## Reenvío de entrada

El handler `email()` reenvía cada mensaje recibido a Gmail y a la dirección técnica de Resend que corresponda:

- `info@renovah2o.com` → inbox Clientes.
- `estimaciones@renovah2o.com` → inbox Estimaciones.
- `ordenes@renovah2o.com` → inbox Órdenes y facturas.
- Cualquier otro alias → inbox Clientes como destino de respaldo.

Antes de activar la regla de Cloudflare Email Routing, hay que verificar las tres direcciones técnicas de Resend como destinos en Cloudflare. La regla actual que envía todo a Gmail debe mantenerse activa hasta completar y probar el Worker.

## Estado

Primera versión de interfaz y API. El flujo de mensajes necesita pruebas con correo real antes de cambiar la regla de entrada en producción. Los adjuntos aparecen en la conversación como información, pero su descarga todavía no está implementada.
