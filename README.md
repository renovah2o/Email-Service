# RenovaH2O Mail

Correo web privado para `renovah2o.com`. Usa Resend Inboxes para guardar conversaciones y enviar/responder mensajes, y Cloudflare Email Routing para mantener una copia en Gmail.

## Estado actual

- Worker `renovah2o-mail` publicado en Cloudflare.
- Dominio personalizado `mail.renovah2o.com` asociado al Worker.
- Las tres direcciones técnicas de Resend están verificadas como destinos de Cloudflare.
- La regla catch-all de Cloudflare ya envía los mensajes al Worker.
- El Worker distribuye cada mensaje a Gmail y a la bandeja correspondiente de Resend.
- Los registros MX de Cloudflare se mantienen sin cambios.
- La interfaz está publicada dentro del Worker.

Falta añadir dos secretos para habilitar el inicio de sesión y las operaciones de bandeja desde el sitio: `RESEND_API_KEY` y `MAIL_APP_PASSWORD`.

## Cuentas

- `info@renovah2o.com` — clientes y consultas generales.
- `estimaciones@renovah2o.com` — solicitudes de estimaciones.
- `ordenes@renovah2o.com` — órdenes y facturación.

## Arquitectura

1. Cloudflare Email Routing recibe los mensajes del dominio.
2. Un Worker reenvía una copia a `renovah2o@gmail.com` y otra a la dirección técnica de Resend que corresponde a la cuenta destino.
3. `mail.renovah2o.com` consulta Resend desde el Worker y muestra las conversaciones.
4. Los mensajes nuevos y las respuestas salen por Resend, desde la dirección de la bandeja seleccionada.

No se necesita un VPS.

## Secretos pendientes

En Cloudflare abre:

**Workers & Pages → renovah2o-mail → Settings → Variables and Secrets → Add**

Añade los siguientes elementos como tipo **Secret**:

### 1. `RESEND_API_KEY`

- Crea una nueva clave en [Resend API Keys](https://resend.com/api-keys).
- Elige permiso **Full Access**. La bandeja necesita leer hilos, mensajes y carpetas, además de enviar y responder; una clave solo de envío no es suficiente.
- Pega el valor de la clave en el secreto de Cloudflare.
- No la pongas en GitHub ni la compartas en chats.

### 2. `MAIL_APP_PASSWORD`

- Elige una contraseña fuerte para entrar a `mail.renovah2o.com`.
- Guárdala en tu administrador de contraseñas.
- Añádela como secreto de Cloudflare.

### Ya configurado: `SESSION_SECRET`

La clave de sesión se creó y guardó directamente como secreto en Cloudflare. No necesitas añadirla ni copiarla.

Después de agregar los dos secretos pendientes, guarda y despliega los cambios del Worker.

## Prueba de correo

Envía un correo de prueba desde una cuenta externa a cada una:

- `info@renovah2o.com`
- `estimaciones@renovah2o.com`
- `ordenes@renovah2o.com`

Debe aparecer una copia en Gmail y otra en la bandeja de Resend correspondiente. El sitio consulta Resend para mostrar y responder los mensajes.

## Funciones de la primera versión

- Acceso privado con contraseña y sesión segura.
- Tres cuentas de correo.
- Recibidos, enviados, archivados, spam y papelera.
- Búsqueda de conversaciones.
- Lectura de mensajes HTML aislados o texto.
- Redacción de nuevos correos.
- Respuestas y respuesta a todos.
- Interfaz adaptable a computadoras y móviles.
- Reenvío entrante a Gmail y Resend.

La descarga de adjuntos, paginación avanzada, borradores visibles y administración multiusuario quedan para una siguiente iteración. Prueba el flujo con correos reales antes de depender de él como única bandeja de trabajo.

## Desarrollo local

1. Clona el repositorio y ejecuta `npm install`.
2. Ejecuta `npx wrangler login`.
3. Configura los secretos en tu entorno local con `npx wrangler secret put NOMBRE`.
4. Ejecuta `npm run dev` o `npm run deploy`.

No guardes credenciales en archivos versionados.
