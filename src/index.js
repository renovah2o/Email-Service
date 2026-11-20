const SESSION_COOKIE = "renova_mail_session";
const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const INBOXES = {
  info: {
    key: "info",
    id: "8ecfea07-86fc-4e32-8345-613366bc21f1",
    email: "info@renovah2o.com",
    name: "Clientes",
    description: "Consultas generales y clientes"
  },
  estimaciones: {
    key: "estimaciones",
    id: "26f952a1-b943-42a2-b877-1868cfa29720",
    email: "estimaciones@renovah2o.com",
    name: "Estimaciones",
    description: "Solicitudes y seguimiento de estimaciones"
  },
  ordenes: {
    key: "ordenes",
    id: "afc53909-1acb-4b7b-9e2c-38e46ea53a9e",
    email: "ordenes@renovah2o.com",
    name: "Órdenes y facturas",
    description: "Órdenes, facturación y documentos"
  }
};

const VALID_FOLDERS = new Set(["inbox", "sent", "archive", "spam", "trash"]);

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function createSession(secret) {
  const payload = bytesToBase64Url(
    encoder.encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS }))
  );
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return payload + "." + bytesToBase64Url(new Uint8Array(signature));
}

async function verifySession(token, secret) {
  if (!token || !secret) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  try {
    const key = await hmacKey(secret);
    const signature = base64UrlToBytes(parts[1]);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signature,
      encoder.encode(parts[0])
    );

    if (!valid) return false;

    const payload = JSON.parse(decoder.decode(base64UrlToBytes(parts[0])));
    return Number.isFinite(payload.exp) && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function readCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  const item = cookieHeader.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(name + "="));
  return item ? item.slice(name.length + 1) : "";
}

function sessionCookie(value, maxAge = SESSION_SECONDS) {
  return SESSION_COOKIE + "=" + value +
    "; Path=/; Max-Age=" + maxAge +
    "; HttpOnly; Secure; SameSite=Strict";
}

function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;

  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function constantTimeEqual(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);

  for (let i = 0; i < length; i += 1) {
    difference |= (left[i] || 0) ^ (right[i] || 0);
  }

  return difference === 0;
}

async function parseBody(request) {
  const raw = await request.text();
  if (raw.length > 100_000) {
    throw new Error("La solicitud es demasiado grande.");
  }
  return raw ? JSON.parse(raw) : {};
}

async function resendRequest(env, path, options = {}) {
  if (!env.RESEND_API_KEY) {
    throw new Error("Falta configurar el secreto RESEND_API_KEY en Cloudflare.");
  }

  const headers = {
    Authorization: "Bearer " + env.RESEND_API_KEY,
    Accept: "application/json"
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  const response = await fetch("https://api.resend.com" + path, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });

  let result = {};
  try {
    result = await response.json();
  } catch {
    result = {};
  }

  if (!response.ok) {
    const message = result.message || result.error || "Resend no pudo completar la solicitud.";
    throw new Error(message);
  }

  return result;
}

function getInbox(key) {
  return Object.prototype.hasOwnProperty.call(INBOXES, key) ? INBOXES[key] : null;
}

function inboxList() {
  return Object.values(INBOXES).map(({ key, id, email, name, description }) => ({
    key, id, email, name, description
  }));
}

async function requireSession(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  return verifySession(token, env.SESSION_SECRET);
}

function safeFolder(value) {
  return VALID_FOLDERS.has(value) ? value : "inbox";
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") {
    return json({ ok: true, service: "RenovaH2O Mail" });
  }

  if (path === "/api/session" && method === "GET") {
    return json({ authenticated: await requireSession(request, env) });
  }

  if (path === "/api/login" && method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
    if (!env.MAIL_APP_PASSWORD || !env.SESSION_SECRET) {
      return json({ error: "Falta configurar el acceso privado en Cloudflare." }, 503);
    }

    let body;
    try {
      body = await parseBody(request);
    } catch {
      return json({ error: "No se pudo leer la solicitud." }, 400);
    }

    if (!constantTimeEqual(body.password || "", env.MAIL_APP_PASSWORD)) {
      return json({ error: "Contraseña incorrecta." }, 401);
    }

    const token = await createSession(env.SESSION_SECRET);
    return json(
      { authenticated: true },
      200,
      { "Set-Cookie": sessionCookie(token) }
    );
  }

  if (path === "/api/logout" && method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
    return json(
      { authenticated: false },
      200,
      { "Set-Cookie": sessionCookie("", 0) }
    );
  }

  if (!(await requireSession(request, env))) {
    return json({ error: "Tu sesión expiró. Inicia sesión nuevamente." }, 401);
  }

  if (path === "/api/inboxes" && method === "GET") {
    return json({ data: inboxList() });
  }

  const parts = path.split("/").filter(Boolean);
  if (parts[0] !== "api" || parts[1] !== "inboxes" || !parts[2]) {
    return json({ error: "Ruta no encontrada." }, 404);
  }

  const inbox = getInbox(parts[2]);
  if (!inbox) return json({ error: "Bandeja no encontrada." }, 404);

  try {
    if (parts.length === 4 && parts[3] === "threads" && method === "GET") {
      const folder = safeFolder(url.searchParams.get("folder") || "inbox");
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 40), 1), 100);
      const query = new URLSearchParams({ folders: folder, limit: String(limit) });
      const after = url.searchParams.get("after");
      if (after) query.set("after", after);

      const result = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/threads?" + query.toString()
      );
      return json(result);
    }

    if (parts.length === 4 && parts[3] === "search" && method === "GET") {
      const search = (url.searchParams.get("q") || "").trim().slice(0, 256);
      const folder = safeFolder(url.searchParams.get("folder") || "inbox");
      if (!search) return json({ data: [], has_more: false });

      const query = new URLSearchParams({
        query: search,
        folders: folder,
        limit: "50"
      });
      const result = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/threads/search?" + query.toString()
      );
      return json(result);
    }

    if (parts.length === 5 && parts[3] === "threads" && method === "GET") {
      const threadId = parts[4];
      const [threadResult, emailsResult] = await Promise.all([
        resendRequest(env, "/inboxes/" + inbox.id + "/threads/" + threadId),
        resendRequest(env, "/inboxes/" + inbox.id + "/threads/" + threadId + "/emails?limit=100")
      ]);

      const emailSummaries = emailsResult.data || [];
      const messages = await Promise.all(emailSummaries.map(async (item) => {
        const detail = await resendRequest(
          env,
          "/inboxes/" + inbox.id + "/threads/" + threadId + "/emails/" + item.id
        );
        return detail.data || detail;
      }));

      return json({
        thread: threadResult.data || threadResult,
        emails: messages
      });
    }

    if (parts.length === 5 && parts[3] === "threads" && method === "PATCH") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);

      const body = await parseBody(request);
      const update = {};

      if (typeof body.read === "boolean") update.read = body.read;
      if (typeof body.folder === "string" && VALID_FOLDERS.has(body.folder)) {
        update.folder = body.folder;
      }

      if (!Object.keys(update).length) {
        return json({ error: "No hay cambios válidos." }, 400);
      }

      const result = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/threads/" + parts[4],
        { method: "PATCH", body: update }
      );
      return json(result);
    }

    if (parts.length === 7 && parts[3] === "threads" && parts[5] === "reply" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);

      const body = await parseBody(request);
      const emailId = parts[6];
      const text = String(body.text || "").trim();
      const html = String(body.html || "").trim();

      if (!text && !html) return json({ error: "Escribe el mensaje antes de responder." }, 400);

      const reply = {};
      if (text) reply.text = text;
      if (html) reply.html = html;
      if (body.replyAll === true) reply.reply_all = true;

      const result = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/threads/" + parts[4] + "/emails/" + emailId + "/reply",
        {
          method: "POST",
          body: reply,
          idempotencyKey: crypto.randomUUID()
        }
      );
      return json(result);
    }

    if (parts.length === 4 && parts[3] === "send" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);

      const body = await parseBody(request);
      const recipients = Array.isArray(body.to) ? body.to : [body.to];
      const to = recipients.map((item) => String(item || "").trim()).filter(Boolean);

      if (!to.length || to.length > 20) {
        return json({ error: "Indica entre 1 y 20 destinatarios." }, 400);
      }
      if (to.some((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))) {
        return json({ error: "Revisa las direcciones de correo." }, 400);
      }

      const subject = String(body.subject || "").trim();
      const text = String(body.text || "").trim();
      const html = String(body.html || "").trim();

      if (!subject || (!text && !html)) {
        return json({ error: "El asunto y el contenido del mensaje son obligatorios." }, 400);
      }

      const draft = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/drafts",
        {
          method: "POST",
          body: { to, subject, ...(text ? { text } : {}), ...(html ? { html } : {}) },
          idempotencyKey: crypto.randomUUID()
        }
      );

      const draftId = (draft.data && draft.data.id) || draft.id;
      if (!draftId) throw new Error("Resend no devolvió el identificador del borrador.");

      const sent = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/drafts/" + draftId + "/send",
        {
          method: "POST",
          body: {},
          idempotencyKey: crypto.randomUUID()
        }
      );

      return json({ draft, sent });
    }

    return json({ error: "Ruta no encontrada." }, 404);
  } catch (error) {
    return json({ error: error.message || "Ocurrió un error al consultar el correo." }, 502);
  }
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; frame-src 'self' about:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "Método no permitido." }, 405);
    }

    if (!env.ASSETS) {
      return new Response("Falta configurar el binding de archivos estáticos.", { status: 503 });
    }

    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },

  async email(message, env) {
    const recipient = String(message.to || "").trim().toLowerCase();

    const resendTargets = {
      "info@renovah2o.com": env.RECEIVER_INFO,
      "estimaciones@renovah2o.com": env.RECEIVER_ESTIMACIONES,
      "ordenes@renovah2o.com": env.RECEIVER_ORDENES
    };

    // Unknown aliases still land in the general inbox instead of being lost.
    const resendTarget = resendTargets[recipient] || env.RECEIVER_INFO;
    const destinations = [...new Set([env.GMAIL_FORWARD, resendTarget].filter(Boolean))];

    if (destinations.length < 2) {
      throw new Error("Faltan destinos de reenvío en la configuración.");
    }

    const results = await Promise.allSettled(
      destinations.map((destination) => message.forward(destination))
    );

    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      throw new Error("No se pudo reenviar el mensaje a todos los destinos.");
    }
  }
};
