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
  julian: {
    key: "julian",
    id: "2fbd37c1-2df6-4191-8fb3-40e6e31450ef",
    email: "julian@renovah2o.com",
    name: "Julian",
    description: "Bandeja personal de Julian"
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

const INLINE_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp"
]);

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

function normalizeContentId(value) {
  return String(value || "")
    .trim()
    .replace(/^cid:/i, "")
    .replace(/^<|>$/g, "")
    .trim()
    .toLowerCase();
}

async function hydrateInboxEmailHtml(env, message) {
  if (
    !message ||
    message.direction !== "inbound" ||
    !message.id ||
    typeof message.html !== "string" ||
    !/cid:/i.test(message.html)
  ) {
    return message;
  }

  const emailPath = "/emails/receiving/" + encodeURIComponent(message.id);
  try {
    // Resend's Receiving Emails API resolves CID references as base64 data URIs.
    const received = await resendRequest(env, emailPath + "?html_format=data_uri");
    const receivedEmail = received.data || received;
    if (typeof receivedEmail.html === "string" && !/cid:/i.test(receivedEmail.html)) {
      return { ...message, html: receivedEmail.html };
    }
  } catch (error) {
    console.warn("Resend data_uri hydration failed; trying attachment content_id", {
      emailId: message.id,
      error: String(error?.message || error).slice(0, 300)
    });
  }

  // Fallback for a response that still contains cid: URLs. Resolve the
  // content_id metadata server-side; signed download URLs never reach the browser.
  try {
    const attachmentResult = await resendRequest(
      env,
      emailPath + "/attachments?limit=100"
    );
    const attachments = attachmentResult.data || [];
    const cidMatches = [...message.html.matchAll(/cid:([^"'\s)>]+)/gi)];
    const requiredCids = new Set(cidMatches.map((match) => normalizeContentId(match[1])));
    const cidImages = new Map();
    let totalBytes = 0;

    for (const attachment of attachments) {
      const contentId = normalizeContentId(attachment.content_id);
      const declaredType = String(attachment.content_type || "").toLowerCase();
      if (
        !contentId ||
        !requiredCids.has(contentId) ||
        !INLINE_IMAGE_MIME_TYPES.has(declaredType) ||
        attachment.content_disposition === "attachment" ||
        !attachment.download_url
      ) continue;
      if (cidImages.size >= 8) break;

      let downloadUrl;
      try {
        downloadUrl = new URL(attachment.download_url);
      } catch {
        continue;
      }
      // Never expose or proxy arbitrary URLs: only fetch signed Resend CDN URLs.
      if (downloadUrl.protocol !== "https:" || downloadUrl.hostname !== "cdn.resend.app") continue;

      try {
        const response = await fetch(downloadUrl.href, { redirect: "error" });
        if (!response.ok) continue;
        const declaredLength = Number(response.headers.get("Content-Length") || 0);
        if (declaredLength > 4 * 1024 * 1024 || totalBytes + declaredLength > 8 * 1024 * 1024) {
          continue;
        }
        const actualType = String(response.headers.get("Content-Type") || "")
          .split(";")[0].trim().toLowerCase();
        if (!INLINE_IMAGE_MIME_TYPES.has(actualType) || actualType !== declaredType) continue;

        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > 4 * 1024 * 1024 || totalBytes + buffer.byteLength > 8 * 1024 * 1024) {
          continue;
        }
        totalBytes += buffer.byteLength;
        cidImages.set(contentId, "data:" + actualType + ";base64," + arrayBufferToBase64(buffer));
      } catch (error) {
        console.warn("Resend inline image download failed", {
          emailId: message.id,
          attachmentId: attachment.id,
          error: String(error?.message || error).slice(0, 200)
        });
      }
    }

    if (!cidImages.size) return message;

    let html = message.html.replace(
      /(src\s*=\s*)(["'])cid:([^"']+)\2/gi,
      (full, prefix, quote, cid) => {
        const dataUri = cidImages.get(normalizeContentId(cid));
        return dataUri ? prefix + quote + dataUri + quote : full;
      }
    );
    html = html.replace(
      /url\(\s*(["']?)cid:([^)"']+)\1\s*\)/gi,
      (full, quote, cid) => {
        const dataUri = cidImages.get(normalizeContentId(cid));
        return dataUri ? 'url("' + dataUri + '")' : full;
      }
    );
    return { ...message, html };
  } catch (error) {
    console.warn("Resend attachment metadata lookup failed", {
      emailId: message.id,
      error: String(error?.message || error).slice(0, 300)
    });
    return message;
  }
}

function getInbox(key) {
  return Object.prototype.hasOwnProperty.call(INBOXES, key) ? INBOXES[key] : null;
}

function inboxList() {
  return Object.values(INBOXES).map(({ key, id, email, name, description }) => ({
    key, id, email, name, description
  }));
}

const DEFAULT_SIGNATURE = {
  "enabled": true,
  "html": "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" width=\"600\" style=\"width:600px;max-width:100%;font-family:Arial,Helvetica,sans-serif;color:#000;font-size:14px\">\n<tbody>\n<tr><td style=\"padding:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#000\">Saludos cordiales,</td></tr>\n<tr><td>\n<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000\">\n<tbody><tr>\n<td width=\"150\" style=\"width:150px;vertical-align:middle;padding-right:18px\"><img src=\"https://renovah2o.com/Images/jr.png\" alt=\"Julian Remy\" width=\"130\" border=\"0\" style=\"display:block;width:130px;max-width:130px;height:auto;border:0\"></td>\n<td style=\"vertical-align:middle\">\n<p style=\"margin:0;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:28px;font-weight:600;color:#000\">Julian Remy</p>\n<p style=\"margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#000\">Fundador</p>\n<p style=\"margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;font-weight:500;color:#000\">Ventas&nbsp; | &nbsp;RenovaH2O</p>\n</td>\n<td width=\"30\" style=\"width:30px\"></td>\n<td width=\"1\" style=\"width:1px;border-left:1px solid #0071e3\"></td>\n<td width=\"30\" style=\"width:30px\"></td>\n<td style=\"vertical-align:middle\">\n<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1\">\n<tbody>\n<tr style=\"height:28px\"><td width=\"26\" style=\"width:26px\"><img src=\"https://mail.renovah2o.com/email-signature-icons/email-icon-phone.png\" alt=\"Teléfono\" width=\"18\" height=\"18\" border=\"0\" style=\"display:block;width:18px;height:18px;border:0\"></td><td style=\"font-size:14px;line-height:28px\"><a href=\"tel:+50763518111\" style=\"text-decoration:none;color:#000\">+507 6351-8111</a></td></tr>\n<tr style=\"height:28px\"><td width=\"26\" style=\"width:26px\"><img src=\"https://mail.renovah2o.com/email-signature-icons/email-icon-email.png\" alt=\"Correo\" width=\"18\" height=\"18\" border=\"0\" style=\"display:block;width:18px;height:18px;border:0\"></td><td style=\"font-size:14px;line-height:28px\"><a href=\"mailto:julian@renovah2o.com\" style=\"text-decoration:none;color:#000\">julian@renovah2o.com</a></td></tr>\n<tr style=\"height:28px\"><td width=\"26\" style=\"width:26px\"><img src=\"https://mail.renovah2o.com/email-signature-icons/email-icon-website.png\" alt=\"Sitio web\" width=\"18\" height=\"18\" border=\"0\" style=\"display:block;width:18px;height:18px;border:0\"></td><td style=\"font-size:14px;line-height:28px\"><a href=\"https://renovah2o.com\" style=\"text-decoration:none;color:#000\">www.renovah2o.com</a></td></tr>\n</tbody></table>\n</td></tr></tbody></table>\n</td></tr>\n<tr><td>\n<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" width=\"100%\" style=\"width:100%;font-family:Arial,Helvetica,sans-serif;font-size:14px\">\n<tbody><tr><td height=\"24\" style=\"height:24px;font-size:1px;line-height:1px\">&nbsp;</td></tr><tr><td height=\"1\" style=\"height:1px;border-bottom:1px solid #0071e3;font-size:1px;line-height:1px\">&nbsp;</td></tr><tr><td height=\"24\" style=\"height:24px;font-size:1px;line-height:1px\">&nbsp;</td></tr></tbody></table>\n</td></tr>\n<tr><td>\n<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" width=\"100%\" style=\"width:100%;font-family:Arial,Helvetica,sans-serif;font-size:14px\">\n<tbody><tr>\n<td style=\"vertical-align:top\"><img src=\"https://renovah2o.com/Images/Logo%20R%20Black%20NBG.png\" alt=\"RenovaH2O | Hidrolavado Comercial y Residencial\" width=\"130\" border=\"0\" style=\"display:block;width:130px;max-width:130px;height:auto;border:0\"></td>\n<td align=\"right\" style=\"text-align:right;vertical-align:top;white-space:nowrap\">\n<a href=\"https://instagram.com/renovah2o\" style=\"display:inline-block;text-decoration:none\"><img src=\"https://mail.renovah2o.com/email-signature-icons/v2/email-social-instagram.svg\" alt=\"Instagram\" width=\"28\" height=\"28\" border=\"0\" style=\"display:block;width:28px;height:28px;border:0\"></a>\n<span style=\"display:inline-block;width:5px;font-size:1px\">&nbsp;</span>\n<a href=\"https://youtube.com/@renovah2o\" style=\"display:inline-block;text-decoration:none\"><img src=\"https://mail.renovah2o.com/email-signature-icons/v2/email-social-youtube.svg\" alt=\"YouTube\" width=\"28\" height=\"28\" border=\"0\" style=\"display:block;width:28px;height:28px;border:0\"></a>\n<span style=\"display:inline-block;width:5px;font-size:1px\">&nbsp;</span>\n<a href=\"https://tiktok.com/@renovah2o\" style=\"display:inline-block;text-decoration:none\"><img src=\"https://mail.renovah2o.com/email-signature-icons/v2/email-social-tiktok.svg\" alt=\"TikTok\" width=\"28\" height=\"28\" border=\"0\" style=\"display:block;width:28px;height:28px;border:0\"></a>\n<span style=\"display:inline-block;width:5px;font-size:1px\">&nbsp;</span>\n<a href=\"https://www.facebook.com/profile.php?id=61565248268444\" style=\"display:inline-block;text-decoration:none\"><img src=\"https://mail.renovah2o.com/email-signature-icons/v2/email-social-facebook.svg\" alt=\"Facebook\" width=\"28\" height=\"28\" border=\"0\" style=\"display:block;width:28px;height:28px;border:0\"></a>\n<span style=\"display:inline-block;width:5px;font-size:1px\">&nbsp;</span>\n<a href=\"https://wa.me/50763518111\" style=\"display:inline-block;text-decoration:none\"><img src=\"https://mail.renovah2o.com/email-signature-icons/v2/email-social-whatsapp.svg\" alt=\"WhatsApp\" width=\"28\" height=\"28\" border=\"0\" style=\"display:block;width:28px;height:28px;border:0\"></a>\n</td></tr></tbody></table>\n</td></tr>\n<tr><td style=\"padding-top:16px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px;color:#000;text-align:justify;text-justify:inter-word\">\n<p style=\"margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px;color:#000;text-align:justify;text-justify:inter-word\">AVISO LEGAL: Este mensaje y sus adjuntos son confidenciales. Si lo recibió por error, notifíquelo y elimínelo. RenovaH2O protege los datos personales conforme a la Ley 81 de 2019 de la República de Panamá.</p>\n</td></tr>\n</tbody></table>",
  "text": "Saludos cordiales,\n\nJulian Remy\nFundador | Ventas · RenovaH2O\n+507 6351-8111\njulian@renovah2o.com\nwww.renovah2o.com\n\nInstagram: https://instagram.com/renovah2o\nYouTube: https://youtube.com/@renovah2o\nTikTok: https://tiktok.com/@renovah2o\nFacebook: https://www.facebook.com/profile.php?id=61565248268444\n\nAVISO LEGAL: Este mensaje y sus adjuntos son confidenciales. Si lo recibió por error, notifíquelo y elimínelo. RenovaH2O protege los datos personales conforme a la Ley 81 de 2019 de la República de Panamá."
};

function htmlToText(value) {
  return String(value || "")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|div|tr|td|h[1-6])\s*>/gi, "\n")
    .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gis, "$2 ($1)")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function escapeEmailHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function textToEmailHtml(value) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.7">' +
    escapeEmailHtml(value).replace(/\r?\n/g, "<br>") + "</div>";
}

async function getSignatureConfig(env) {
  try {
    const stored = await env.MAIL_SETTINGS.get("signature-config");
    if (stored) {
      const parsed = JSON.parse(stored);
      return {
        enabled: parsed.enabled !== false,
        html: typeof parsed.html === "string" ? parsed.html : DEFAULT_SIGNATURE.html,
        text: typeof parsed.text === "string" ? parsed.text : htmlToText(parsed.html || DEFAULT_SIGNATURE.html)
      };
    }
  } catch (error) {
    console.error("No se pudo leer la configuración de firma:", error.message || error);
  }
  return { ...DEFAULT_SIGNATURE };
}

function appendSignatureToMessage(textValue, htmlValue, config) {
  let text = String(textValue || "").trimEnd();
  let html = String(htmlValue || "").trim();
  if (!text && html) text = htmlToText(html);
  if (!html && text && config.enabled) html = textToEmailHtml(text);
  if (!config.enabled) return { text, html };

  const markerLine = String(config.text || "").split(/\r?\n/).find((line) => line.trim())?.trim() || "";
  const alreadyInHtml = html.includes('data-renovah2o-signature="true"');
  const alreadyInText = Boolean(config.text) && text.trimEnd().endsWith(String(config.text).trim());

  if (!alreadyInHtml && config.html) {
    html += '<div data-renovah2o-signature="true" style="margin-top:24px;padding-top:16px">' + config.html + "</div>";
  }
  if (!alreadyInText && config.text) {
    text = [text, "--", config.text].filter(Boolean).join("\n\n");
  }
  return { text, html };
}

async function requireSession(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  return verifySession(token, env.SESSION_SECRET);
}

function safeFolder(value) {
  return VALID_FOLDERS.has(value) ? value : "inbox";
}

function normalizeRecipients(value) {
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => String(item || "").split(/[;,\n]+/))
    .map((item) => item.trim())
    .filter(Boolean);
}

function validRecipients(values) {
  return values.every((address) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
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

  if (path === "/api/diagnostics/email-routing" && method === "GET") {
    const keys = ["info", "julian", "ordenes", "unknown"];
    const diagnostics = {};
    const history = {};
    await Promise.all(keys.map(async (key) => {
      try {
        const [stored, listed] = await Promise.all([
          env.MAIL_SETTINGS.get("email-routing-debug:" + key),
          env.MAIL_SETTINGS.list({
            prefix: "email-routing-history:" + key + ":",
            limit: 1000
          })
        ]);
        diagnostics[key] = stored ? JSON.parse(stored) : null;
        const entries = await Promise.all((listed.keys || []).map(async (item) => {
          try {
            const value = await env.MAIL_SETTINGS.get(item.name);
            return value ? JSON.parse(value) : null;
          } catch {
            return null;
          }
        }));
        history[key] = entries
          .filter(Boolean)
          .sort((a, b) => String(b.failedAt || "").localeCompare(String(a.failedAt || "")))
          .slice(0, 50);
      } catch (error) {
        diagnostics[key] = diagnostics[key] || {
          error: "No se pudo leer el registro de diagnóstico."
        };
        history[key] = { error: "No se pudo leer el historial de fallos." };
      }
    }));
    return json({ data: diagnostics, history });
  }

  if (path === "/api/signature" && method === "GET") {
    return json({ data: await getSignatureConfig(env) });
  }

  if (path === "/api/signature" && method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
    let body;
    try {
      body = await parseBody(request);
    } catch {
      return json({ error: "No se pudo leer la configuración." }, 400);
    }
    const html = typeof body.html === "string" ? body.html.trim() : "";
    const enabled = body.enabled !== false;
    if (html.length > 30000) return json({ error: "La firma supera el tamaño permitido." }, 413);
    if (enabled && !html) return json({ error: "Agrega el HTML de la firma o desactiva su uso automático." }, 400);
    const config = {
      enabled,
      html,
      text: html ? htmlToText(html) : ""
    };
    await env.MAIL_SETTINGS.put("signature-config", JSON.stringify(config));
    return json({ ok: true, data: config });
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
        return hydrateInboxEmailHtml(env, detail.data || detail);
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

      const cc = normalizeRecipients(body.cc);
      const bcc = normalizeRecipients(body.bcc);
      if (!validRecipients([...cc, ...bcc]) || cc.length + bcc.length >= 50) {
        return json({ error: "Revisa las direcciones de CC y BCC (menos de 50 en total)." }, 400);
      }

      const signature = await getSignatureConfig(env);
      const signedMessage = appendSignatureToMessage(text, html, signature);
      const reply = {};
      if (signedMessage.text) reply.text = signedMessage.text;
      if (signedMessage.html) reply.html = signedMessage.html;
      if (cc.length) reply.cc = cc;
      if (bcc.length) reply.bcc = bcc;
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

    if (parts.length === 4 && parts[3] === "drafts" && method === "GET") {
      const result = await resendRequest(env, "/inboxes/" + inbox.id + "/drafts?limit=100");
      return json(result);
    }

    if (parts.length === 5 && parts[3] === "drafts" && method === "GET") {
      const draftId = parts[4];
      const result = await resendRequest(env, "/inboxes/" + inbox.id + "/drafts/" + draftId);
      return json(result);
    }

    if (parts.length === 5 && parts[3] === "drafts" && method === "PATCH") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
      const draftId = parts[4];
      const body = await parseBody(request);
      const update = {};
      if (body.to !== undefined) {
        const to = normalizeRecipients(body.to);
        if (!to.length || !validRecipients(to)) return json({ error: "Revisa las direcciones de Para." }, 400);
        update.to = to;
      }
      if (body.cc !== undefined) {
        const cc = normalizeRecipients(body.cc);
        if (!validRecipients(cc)) return json({ error: "Revisa las direcciones de CC." }, 400);
        update.cc = cc;
      }
      if (body.bcc !== undefined) {
        const bcc = normalizeRecipients(body.bcc);
        if (!validRecipients(bcc)) return json({ error: "Revisa las direcciones de BCC." }, 400);
        update.bcc = bcc;
      }
      if (typeof body.subject === "string") update.subject = body.subject;
      if (typeof body.text === "string") update.text = body.text;
      if (typeof body.html === "string") update.html = body.html;
      if (!Object.keys(update).length) return json({ error: "No hay cambios válidos para guardar." }, 400);
      const result = await resendRequest(env, "/inboxes/" + inbox.id + "/drafts/" + draftId, {
        method: "PATCH",
        body: update,
        idempotencyKey: crypto.randomUUID()
      });
      return json(result);
    }

    if (parts.length === 6 && parts[3] === "drafts" && parts[5] === "send" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
      const draftId = parts[4];
      const storedDraftResult = await resendRequest(env, "/inboxes/" + inbox.id + "/drafts/" + draftId);
      const storedDraft = storedDraftResult.data || storedDraftResult;
      const signature = await getSignatureConfig(env);
      const signedDraft = appendSignatureToMessage(
        storedDraft.text || htmlToText(storedDraft.html || ""),
        storedDraft.html || "",
        signature
      );
      const draftUpdate = {};
      if (signedDraft.text) draftUpdate.text = signedDraft.text;
      if (signedDraft.html) draftUpdate.html = signedDraft.html;
      if (Object.keys(draftUpdate).length) {
        await resendRequest(env, "/inboxes/" + inbox.id + "/drafts/" + draftId, {
          method: "PATCH",
          body: draftUpdate,
          idempotencyKey: crypto.randomUUID()
        });
      }
      const result = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/drafts/" + draftId + "/send",
        { method: "POST", body: {}, idempotencyKey: crypto.randomUUID() }
      );
      return json(result);
    }

    if (parts.length === 4 && parts[3] === "send" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);

      const body = await parseBody(request);
      const to = normalizeRecipients(body.to);
      const cc = normalizeRecipients(body.cc);
      const bcc = normalizeRecipients(body.bcc);
      const allRecipients = [...to, ...cc, ...bcc];

      if (!to.length || allRecipients.length > 50) {
        return json({ error: "Indica al menos un destinatario en Para y hasta 50 destinatarios en total." }, 400);
      }
      if (!validRecipients(allRecipients)) {
        return json({ error: "Revisa las direcciones de Para, CC y BCC." }, 400);
      }

      const subject = String(body.subject || "").trim();
      const text = String(body.text || "").trim();
      const html = String(body.html || "").trim();

      if (!subject || (!text && !html)) {
        return json({ error: "El asunto y el contenido del mensaje son obligatorios." }, 400);
      }

      const signature = await getSignatureConfig(env);
      const signedMessage = appendSignatureToMessage(text, html, signature);
      const draft = await resendRequest(
        env,
        "/inboxes/" + inbox.id + "/drafts",
        {
          method: "POST",
          body: { to, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}), subject, ...(signedMessage.text ? { text: signedMessage.text } : {}), ...(signedMessage.html ? { html: signedMessage.html } : {}) },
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

const INLINE_ASSETS = {"/":{"body":"<!doctype html>\n<html lang=\"es\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <meta name=\"color-scheme\" content=\"light\">\n  <meta name=\"theme-color\" content=\"#111111\">\n  <title>RenovaH2O Mail</title>\n  <link rel=\"icon\" href=\"/favicon.svg\" type=\"image/svg+xml\">\n  <link rel=\"stylesheet\" href=\"/styles.css?v=20261224-mobile-email-fit-v1\">\n  <script src=\"/app.js?v=20261224-mobile-email-fit-v1\" defer></script>\n</head>\n<body>\n  <div id=\"login-screen\" class=\"login-screen\">\n    <div class=\"login-card\">\n      <div class=\"brand-mark\">R</div>\n      <p class=\"eyebrow\">RENOVAH2O</p>\n      <h1>Correo profesional</h1>\n      <p class=\"muted\">Inicia sesión para acceder a las bandejas de tu dominio.</p>\n      <form id=\"login-form\">\n        <label for=\"login-password\">Contraseña de acceso</label>\n        <input id=\"login-password\" name=\"password\" type=\"password\" autocomplete=\"current-password\" required>\n        <button class=\"button button-primary full-width\" type=\"submit\">Entrar</button>\n        <p id=\"login-error\" class=\"form-error\" role=\"alert\"></p>\n      </form>\n      <p class=\"login-foot\">mail.renovah2o.com</p>\n    </div>\n  </div>\n\n  <div id=\"app-shell\" class=\"app-shell hidden\">\n    <header class=\"topbar\">\n      <div class=\"brand\">\n        <button id=\"mobile-inbox-button\" class=\"brand-mark small mobile-inbox-trigger\" type=\"button\" aria-label=\"Seleccionar bandeja\" aria-haspopup=\"true\" aria-expanded=\"false\" aria-controls=\"mobile-inbox-menu\">R</button>\n        <div>\n          <strong>RenovaH2O</strong>\n          <span>Mail</span>\n        </div>\n      </div>\n      <div id=\"mobile-inbox-menu\" class=\"mobile-inbox-menu hidden\">\n        <p class=\"sidebar-label\">CUENTAS</p>\n        <nav id=\"mobile-inbox-nav\" class=\"inbox-nav\" aria-label=\"Seleccionar cuenta de correo\"></nav>\n        <div class=\"mobile-menu-divider\"></div>\n        <p class=\"sidebar-label\">CARPETAS</p>\n        <nav id=\"mobile-folder-nav\" class=\"folder-nav mobile-folder-nav\" aria-label=\"Carpetas de la cuenta activa\"></nav>\n      </div>\n      <div class=\"topbar-actions\">\n        <span id=\"connection-status\" class=\"connection-status\"><i></i> Conectado</span>\n        <button id=\"refresh-button\" class=\"icon-button\" type=\"button\" title=\"Actualizar\" aria-label=\"Actualizar\">\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4\"/></svg>\n        </button>\n        <button id=\"signature-settings-button\" class=\"icon-button\" type=\"button\" title=\"Configurar firma\" aria-label=\"Configurar firma\">\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z\"/><path d=\"m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.4.8l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.4-.8l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.7l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.4-.8l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.4.8l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1 0 1.7Z\"/></svg>\n        </button>\n        <button id=\"compose-button\" class=\"button button-primary\" type=\"button\">Redactar <span>＋</span></button>\n        <button id=\"logout-button\" class=\"icon-button\" type=\"button\" title=\"Cerrar sesión\" aria-label=\"Cerrar sesión\">\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M10 17l5-5-5-5M15 12H3M21 4v16\"/></svg>\n        </button>\n      </div>\n    </header>\n\n    <div class=\"workspace\">\n      <aside class=\"sidebar\">\n        <div class=\"sidebar-label\">CUENTAS</div>\n        <nav id=\"inbox-nav\" class=\"inbox-nav\" aria-label=\"Cuentas de correo\"></nav>\n        <div class=\"sidebar-divider\"></div>\n        <div class=\"sidebar-label\">CARPETAS</div>\n        <nav class=\"folder-nav\" aria-label=\"Carpetas\">\n          <button class=\"folder-button active\" data-folder=\"inbox\" type=\"button\">\n            <span class=\"folder-icon\">▣</span><span>Recibidos</span><span id=\"unread-count\" class=\"count\"></span>\n          </button>\n          <button class=\"folder-button\" data-folder=\"drafts\" type=\"button\">\n            <span class=\"folder-icon\">✎</span><span>Borradores</span>\n          </button>\n          <button class=\"folder-button\" data-folder=\"sent\" type=\"button\">\n            <span class=\"folder-icon\">↗</span><span>Enviados</span>\n          </button>\n          <button class=\"folder-button\" data-folder=\"archive\" type=\"button\">\n            <span class=\"folder-icon\">▤</span><span>Archivados</span>\n          </button>\n          <button class=\"folder-button\" data-folder=\"spam\" type=\"button\">\n            <span class=\"folder-icon\">!</span><span>Spam</span>\n          </button>\n          <button class=\"folder-button\" data-folder=\"trash\" type=\"button\">\n            <span class=\"folder-icon\">⌫</span><span>Papelera</span>\n          </button>\n        </nav>\n        <div class=\"sidebar-bottom\">\n          <span class=\"secure-dot\"></span>\n          <span>Conexión protegida</span>\n        </div>\n      </aside>\n\n      <section id=\"thread-list-pane\" class=\"thread-list-pane\">\n        <div class=\"list-heading\">\n          <div>\n            <p class=\"eyebrow\">BANDEJA</p>\n            <h1 id=\"list-title\">Recibidos</h1>\n          </div>\n          <span id=\"thread-total\" class=\"muted small-text\"></span>\n        </div>\n        <div class=\"search-wrap\">\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"10.8\" cy=\"10.8\" r=\"6.8\"/><path d=\"m16 16 5 5\"/></svg>\n          <input id=\"search-input\" type=\"search\" placeholder=\"Buscar correos...\" autocomplete=\"off\">\n          <button id=\"clear-search\" type=\"button\" aria-label=\"Limpiar búsqueda\" class=\"clear-search hidden\">×</button>\n        </div>\n        <div id=\"thread-list\" class=\"thread-list\" aria-live=\"polite\">\n          <div class=\"loading-state\">Cargando mensajes…</div>\n        </div>\n        <div id=\"list-footer\" class=\"list-footer\"></div>\n      </section>\n\n      <main id=\"message-pane\" class=\"message-pane\">\n        <div class=\"empty-message\">\n          <div class=\"empty-icon\">✉</div>\n          <h2>Tu correo, en un solo lugar</h2>\n          <p>Selecciona una conversación para leerla o redacta un mensaje nuevo.</p>\n        </div>\n      </main>\n    </div>\n  </div>\n\n  <main id=\"compose-page\" class=\"compose-page hidden\" aria-labelledby=\"compose-title\">\n    <header class=\"compose-page-header\">\n      <div class=\"compose-page-brand\">\n        <div class=\"brand-mark small\">R</div>\n        <div><strong>RenovaH2O</strong><span>Mail</span></div>\n      </div>\n      <div class=\"compose-page-header-actions\">\n        <span class=\"compose-page-label\">REDACCIÓN DE CORREO</span>\n        <button class=\"button\" type=\"button\" data-close-compose>Cancelar</button>\n      </div>\n    </header>\n\n    <form id=\"compose-form\" class=\"compose-page-form\">\n      <div class=\"compose-page-scroll\">\n        <div class=\"compose-page-content\">\n          <div class=\"compose-page-title-row\">\n            <div>\n              <p class=\"eyebrow\">RENOVAH2O MAIL</p>\n              <h1 id=\"compose-title\">Nuevo correo</h1>\n            </div>\n            <p class=\"muted small-text\">El mensaje se enviará con formato HTML.</p>\n          </div>\n\n          <section class=\"compose-envelope\">\n            <div id=\"compose-from-wrap\">\n              <label for=\"compose-from\">Enviar desde</label>\n              <select id=\"compose-from\" name=\"from\"></select>\n            </div>\n            <div id=\"compose-to-wrap\">\n              <label for=\"compose-to\">Para</label>\n              <input id=\"compose-to\" name=\"to\" type=\"text\" inputmode=\"email\" placeholder=\"cliente@correo.com\" autocomplete=\"off\">\n            </div>\n            <div id=\"compose-recipient-options-wrap\">\n              <button id=\"compose-recipient-toggle\" class=\"compose-recipient-toggle\" type=\"button\" aria-expanded=\"false\" aria-controls=\"compose-extra-recipient-fields\">Agregar CC y BCC</button>\n              <div id=\"compose-extra-recipient-fields\" class=\"compose-extra-recipient-fields hidden\">\n                <div>\n                  <label for=\"compose-cc\">CC</label>\n                  <input id=\"compose-cc\" name=\"cc\" type=\"text\" inputmode=\"email\" placeholder=\"copia@correo.com\" autocomplete=\"off\">\n                </div>\n                <div>\n                  <label for=\"compose-bcc\">BCC</label>\n                  <input id=\"compose-bcc\" name=\"bcc\" type=\"text\" inputmode=\"email\" placeholder=\"copia oculta@correo.com\" autocomplete=\"off\">\n                </div>\n              </div>\n            </div>\n            <div id=\"compose-subject-wrap\">\n              <label for=\"compose-subject\">Asunto</label>\n              <input id=\"compose-subject\" name=\"subject\" type=\"text\" maxlength=\"2000\">\n            </div>\n            <div id=\"compose-reply-summary\" class=\"compose-reply-summary hidden\"></div>\n          </section>\n\n          <section class=\"compose-message-section\">\n            <div class=\"editor-heading\">\n              <label>Mensaje</label>\n              <span class=\"muted small-text\">Contenido editable</span>\n            </div>\n            <div class=\"editor-toolbar\" role=\"toolbar\" aria-label=\"Formato del mensaje\">\n              <button type=\"button\" data-editor-command=\"bold\" aria-label=\"Negrita\" title=\"Negrita\"><strong>B</strong></button>\n              <button type=\"button\" data-editor-command=\"italic\" aria-label=\"Cursiva\" title=\"Cursiva\"><em>I</em></button>\n              <button type=\"button\" data-editor-command=\"underline\" aria-label=\"Subrayado\" title=\"Subrayado\"><span style=\"text-decoration:underline\">U</span></button>\n              <span class=\"editor-toolbar-divider\"></span>\n              <button type=\"button\" data-editor-command=\"insertUnorderedList\" aria-label=\"Lista\" title=\"Lista\">•≡</button>\n              <button type=\"button\" data-editor-command=\"insertHorizontalRule\" aria-label=\"Insertar línea\" title=\"Insertar línea\">―</button>\n              <button type=\"button\" data-editor-command=\"createLink\" aria-label=\"Insertar enlace\" title=\"Insertar enlace\">↗</button>\n            </div>\n            <div id=\"compose-body\" class=\"compose-editor\" aria-label=\"Contenido del correo\">\n              <div class=\"compose-body-content\" data-email-body contenteditable=\"true\"></div>\n            </div>\n\n          </section>\n\n          <div id=\"reply-all-wrap\" class=\"reply-all-wrap hidden\">\n            <label class=\"reply-all-label\"><input id=\"compose-reply-all\" type=\"checkbox\"> Responder a todos</label>\n          </div>\n          <p class=\"compose-preview-note\">La firma aparece integrada al final del mensaje, tal como se enviará al destinatario.</p>\n          <p id=\"compose-error\" class=\"form-error\" role=\"alert\"></p>\n        </div>\n      </div>\n\n      <footer class=\"compose-page-footer\">\n        <span class=\"muted small-text\">El correo saldrá desde la cuenta seleccionada.</span>\n        <div class=\"compose-page-footer-actions\">\n          <button id=\"compose-save\" class=\"button\" type=\"button\" hidden>Guardar borrador</button>\n          <button id=\"compose-submit\" class=\"button button-primary\" type=\"submit\">Enviar correo <span>↗</span></button>\n        </div>\n      </footer>\n    </form>\n  </main>\n\n  <div id=\"signature-modal\" class=\"modal hidden\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"signature-title\">\n    <div class=\"modal-backdrop\" data-close-signature></div>\n    <section class=\"compose-card signature-card\">\n      <header class=\"compose-header\">\n        <div>\n          <p class=\"eyebrow\">CONFIGURACIÓN DEL CORREO</p>\n          <h2 id=\"signature-title\">Firma de correo</h2>\n        </div>\n        <button class=\"icon-button\" type=\"button\" data-close-signature aria-label=\"Cerrar\">×</button>\n      </header>\n      <form id=\"signature-form\">\n        <label class=\"signature-toggle\" for=\"signature-enabled\">\n          <input id=\"signature-enabled\" type=\"checkbox\" checked>\n          <span><strong>Agregar automáticamente a todos los correos</strong><small>Mensajes nuevos, respuestas y borradores enviados desde cualquiera de las bandejas.</small></span>\n        </label>\n        <label for=\"signature-html\">Firma en HTML</label>\n        <textarea id=\"signature-html\" rows=\"12\" spellcheck=\"false\" placeholder=\"Pega aquí el código HTML de tu firma\"></textarea>\n        <div class=\"signature-preview-wrap\">\n          <div class=\"signature-preview-heading\">Vista previa</div>\n          <iframe id=\"signature-preview\" title=\"Vista previa de la firma\" sandbox=\"\"></iframe>\n        </div>\n        <p id=\"signature-error\" class=\"form-error\" role=\"alert\"></p>\n        <div class=\"compose-actions\">\n          <span class=\"muted small-text\">Los cambios se guardan para las tres cuentas de RenovaH2O.</span>\n          <button class=\"button button-primary\" type=\"submit\">Guardar firma</button>\n        </div>\n      </form>\n    </section>\n  </div>\n\n  <div id=\"toast\" class=\"toast\" role=\"status\" aria-live=\"polite\"></div>\n</body>\n</html>\n","contentType":"text/html; charset=utf-8","cache":"no-store"},"/app.js":{"body":"const state = {\n  inboxes: [],\n  activeInbox: \"info\",\n  folder: \"inbox\",\n  threads: [],\n  selectedThreadId: null,\n  selectedThread: null,\n  loading: false,\n  search: \"\",\n  searchTimer: null,\n  activeDraftId: null,\n  originalDraftText: \"\",\n  signature: { enabled: true, html: \"\", text: \"\" },\n  replyContext: null\n};\n\nconst $ = (selector) => document.querySelector(selector);\n\nconst elements = {\n  loginScreen: $(\"#login-screen\"),\n  appShell: $(\"#app-shell\"),\n  loginForm: $(\"#login-form\"),\n  loginPassword: $(\"#login-password\"),\n  loginError: $(\"#login-error\"),\n  inboxNav: $(\"#inbox-nav\"),\n  mobileInboxNav: $(\"#mobile-inbox-nav\"),\n  mobileFolderNav: $(\"#mobile-folder-nav\"),\n  mobileInboxMenu: $(\"#mobile-inbox-menu\"),\n  mobileInboxButton: $(\"#mobile-inbox-button\"),\n  threadList: $(\"#thread-list\"),\n  listTitle: $(\"#list-title\"),\n  threadTotal: $(\"#thread-total\"),\n  messagePane: $(\"#message-pane\"),\n  searchInput: $(\"#search-input\"),\n  clearSearch: $(\"#clear-search\"),\n  composePage: $(\"#compose-page\"),\n  composeSignatureWrap: $(\"#compose-signature-wrap\"),\n  composeSignaturePreview: $(\"#compose-signature-preview\"),\n  composeForm: $(\"#compose-form\"),\n  composeFrom: $(\"#compose-from\"),\n  composeBody: $(\"#compose-body\"),\n  composeTo: $(\"#compose-to\"),\n  composeCc: $(\"#compose-cc\"),\n  composeBcc: $(\"#compose-bcc\"),\n  composeRecipientFields: $(\"#compose-extra-recipient-fields\"),\n  composeRecipientToggle: $(\"#compose-recipient-toggle\"),\n  composeSubject: $(\"#compose-subject\"),\n  composeFromWrap: $(\"#compose-from-wrap\"),\n  composeToWrap: $(\"#compose-to-wrap\"),\n  composeSubjectWrap: $(\"#compose-subject-wrap\"),\n  composeReplySummary: $(\"#compose-reply-summary\"),\n  replyAllWrap: $(\"#reply-all-wrap\"),\n  signatureModal: $(\"#signature-modal\"),\n  signatureHtml: $(\"#signature-html\"),\n  signatureEnabled: $(\"#signature-enabled\"),\n  signaturePreview: $(\"#signature-preview\"),\n  toast: $(\"#toast\"),\n  connectionStatus: $(\"#connection-status\")\n};\n\nfunction escapeHtml(value) {\n  return String(value ?? \"\").replace(/[&<>\"']/g, (character) => ({\n    \"&\": \"&amp;\",\n    \"<\": \"&lt;\",\n    \">\": \"&gt;\",\n    '\"': \"&quot;\",\n    \"'\": \"&#039;\"\n  })[character]);\n}\n\nfunction parseRecipientInput(value) {\n  const values = Array.isArray(value) ? value : [value];\n  return values\n    .flatMap((item) => String(item || \"\").split(/[;,\\n]+/))\n    .map((item) => item.trim())\n    .filter(Boolean);\n}\n\nfunction recipientInputValue(value) {\n  return parseRecipientInput(value).join(\", \");\n}\n\nfunction validRecipientInput(values) {\n  return values.every((address) => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(address));\n}\n\nfunction setRecipientFieldsExpanded(expanded) {\n  elements.composeRecipientFields.classList.toggle(\"hidden\", !expanded);\n  elements.composeRecipientToggle.setAttribute(\"aria-expanded\", String(expanded));\n  elements.composeRecipientToggle.textContent = expanded ? \"Ocultar CC y BCC\" : \"Agregar CC y BCC\";\n}\n\nfunction formatDate(value) {\n  if (!value) return \"\";\n  const date = new Date(value);\n  if (Number.isNaN(date.getTime())) return \"\";\n  const now = new Date();\n  const sameDay = date.toDateString() === now.toDateString();\n  return new Intl.DateTimeFormat(\"es-PA\", sameDay\n    ? { hour: \"2-digit\", minute: \"2-digit\" }\n    : { day: \"2-digit\", month: \"short\" }\n  ).format(date);\n}\n\nfunction formatFullDate(value) {\n  if (!value) return \"\";\n  const date = new Date(value);\n  if (Number.isNaN(date.getTime())) return \"\";\n  return new Intl.DateTimeFormat(\"es-PA\", {\n    dateStyle: \"medium\",\n    timeStyle: \"short\"\n  }).format(date);\n}\n\nfunction senderName(value) {\n  const raw = String(value || \"Remitente desconocido\");\n  const match = raw.match(/^\"?([^\"<]+)\"?\\s*</);\n  return (match ? match[1] : raw).trim();\n}\n\nfunction initials(value) {\n  const name = senderName(value).replace(/<.*>/, \"\").trim();\n  const words = name.split(/\\s+/).filter(Boolean);\n  return (words.length > 1\n    ? words[0][0] + words[1][0]\n    : (words[0] || \"?\").slice(0, 2)\n  ).toUpperCase();\n}\n\nasync function api(path, options = {}) {\n  const response = await fetch(path, {\n    credentials: \"same-origin\",\n    ...options,\n    headers: {\n      \"Content-Type\": \"application/json\",\n      ...(options.headers || {})\n    }\n  });\n\n  let data = {};\n  try {\n    data = await response.json();\n  } catch {\n    data = {};\n  }\n\n  if (response.status === 401) {\n    showLogin(\"Tu sesión expiró. Inicia sesión otra vez.\");\n    throw new Error(data.error || \"Sesión no válida.\");\n  }\n\n  if (!response.ok) {\n    throw new Error(data.error || \"No se pudo completar la solicitud.\");\n  }\n\n  return data;\n}\n\nfunction showLogin(message = \"\") {\n  elements.appShell.classList.add(\"hidden\");\n  elements.loginScreen.classList.remove(\"hidden\");\n  elements.loginError.textContent = message;\n  elements.loginPassword.value = \"\";\n  window.clearInterval(window.mailRefreshTimer);\n}\n\nfunction showApp() {\n  elements.loginScreen.classList.add(\"hidden\");\n  elements.appShell.classList.remove(\"hidden\");\n}\n\nfunction showToast(message, isError = false) {\n  elements.toast.textContent = message;\n  elements.toast.classList.toggle(\"error\", isError);\n  elements.toast.classList.add(\"visible\");\n  window.clearTimeout(window.toastTimer);\n  window.toastTimer = window.setTimeout(() => {\n    elements.toast.classList.remove(\"visible\");\n  }, 3000);\n}\n\nfunction setLoading(isLoading) {\n  state.loading = isLoading;\n  elements.connectionStatus.classList.toggle(\"busy\", isLoading);\n}\n\nfunction activeInbox() {\n  return state.inboxes.find((inbox) => inbox.key === state.activeInbox);\n}\n\nfunction renderInboxNav() {\n  const inboxItems = state.inboxes.map((inbox) => {\n    const active = inbox.key === state.activeInbox;\n    const initialsText = inbox.email.split(\"@\")[0].slice(0, 2).toUpperCase();\n    return `\n      <button class=\"inbox-item ${active ? \"active\" : \"\"}\" data-inbox=\"${escapeHtml(inbox.key)}\" type=\"button\">\n        <span class=\"inbox-avatar\">${escapeHtml(initialsText)}</span>\n        <span class=\"inbox-copy\">\n          <strong>${escapeHtml(inbox.name)}</strong>\n          <small>${escapeHtml(inbox.email)}</small>\n        </span>\n        <span class=\"inbox-arrow\">›</span>\n      </button>\n    `;\n  }).join(\"\");\n\n  elements.inboxNav.innerHTML = inboxItems;\n  if (elements.mobileInboxNav) elements.mobileInboxNav.innerHTML = inboxItems;\n\n  elements.composeFrom.innerHTML = state.inboxes.map((inbox) =>\n    `<option value=\"${escapeHtml(inbox.key)}\">${escapeHtml(inbox.email)}</option>`\n  ).join(\"\");\n  elements.composeFrom.value = state.activeInbox;\n  renderMobileFolderNav();\n}\n\nfunction renderMobileFolderNav() {\n  if (!elements.mobileFolderNav) return;\n  const folders = [\n    { key: \"inbox\", label: \"Recibidos\", icon: \"▣\" },\n    { key: \"drafts\", label: \"Borradores\", icon: \"✎\" },\n    { key: \"sent\", label: \"Enviados\", icon: \"↗\" },\n    { key: \"archive\", label: \"Archivados\", icon: \"▤\" },\n    { key: \"spam\", label: \"Spam\", icon: \"!\" },\n    { key: \"trash\", label: \"Papelera\", icon: \"⌫\" }\n  ];\n  elements.mobileFolderNav.innerHTML = folders.map((folder) => {\n    const active = state.folder === folder.key;\n    return `\n      <button class=\"folder-button mobile-folder-button ${active ? \"active\" : \"\"}\" data-folder=\"${folder.key}\" type=\"button\" ${active ? 'aria-current=\"page\"' : \"\"}>\n        <span class=\"folder-icon\">${folder.icon}</span>\n        <span>${folder.label}</span>\n        ${folder.key === \"inbox\" ? '<span id=\"mobile-unread-count\" class=\"count\"></span>' : \"\"}\n      </button>\n    `;\n  }).join(\"\");\n}\n\nfunction folderTitle(folder) {\n  return {\n    inbox: \"Recibidos\",\n    drafts: \"Borradores\",\n    sent: \"Enviados\",\n    archive: \"Archivados\",\n    spam: \"Spam\",\n    trash: \"Papelera\"\n  }[folder] || \"Recibidos\";\n}\n\nfunction setFolder(folder) {\n  elements.appShell.classList.remove(\"show-message-mobile\");\n  state.folder = folder;\n  state.selectedThreadId = null;\n  state.selectedThread = null;\n\n  document.querySelectorAll(\".folder-button, .mobile-folder-button\").forEach((button) => {\n    const active = button.dataset.folder === folder;\n    button.classList.toggle(\"active\", active);\n    if (active) button.setAttribute(\"aria-current\", \"page\");\n    else button.removeAttribute(\"aria-current\");\n  });\n\n  elements.listTitle.textContent = folderTitle(folder);\n  renderEmptyMessage();\n  refreshThreads();\n}\n\nfunction renderEmptyMessage() {\n  stopEmailFrameFits();\n  elements.messagePane.innerHTML = `\n    <div class=\"empty-message\">\n      <div class=\"empty-icon\">✉</div>\n      <h2>Tu correo, en un solo lugar</h2>\n      <p>Selecciona una conversación para leerla o redacta un mensaje nuevo.</p>\n    </div>\n  `;\n}\n\nfunction threadSender(thread) {\n  return thread.from || thread.last_email?.from || thread.sender || thread.latest_email?.from || \"Remitente desconocido\";\n}\n\nfunction threadSubject(thread) {\n  return thread.subject || thread.last_email?.subject || thread.latest_email?.subject || \"(Sin asunto)\";\n}\n\nfunction threadPreview(thread) {\n  const source = thread.preview || thread.snippet || thread.last_email?.text || thread.latest_email?.text || \"\";\n  return String(source).replace(/<[^>]*>/g, \" \").replace(/\\s+/g, \" \").trim();\n}\n\nfunction threadDate(thread) {\n  return thread.received_at || thread.last_received_at || thread.updated_at || thread.last_email?.received_at || thread.latest_email?.received_at;\n}\n\nfunction renderThreads() {\n  const inbox = activeInbox();\n  const isDrafts = state.folder === \"drafts\";\n  elements.threadTotal.textContent = state.threads.length\n    ? state.threads.length + (isDrafts ? (state.threads.length === 1 ? \" borrador\" : \" borradores\") : (state.threads.length === 1 ? \" mensaje\" : \" mensajes\"))\n    : \"\";\n  const unreadCount = state.threads.filter((thread) => thread.read === false).length;\n  const unreadText = unreadCount ? String(unreadCount) : \"\";\n  $(\"#unread-count\").textContent = unreadText;\n  $(\"#mobile-unread-count\")?.replaceChildren(document.createTextNode(unreadText));\n\n  if (!state.threads.length) {\n    elements.threadList.innerHTML = `\n      <div class=\"list-empty\">\n        <span class=\"list-empty-icon\">✉</span>\n        <strong>${state.search ? \"No encontramos resultados\" : (isDrafts ? \"No hay borradores\" : \"Todavía no hay mensajes\")}</strong>\n        <p>${state.search ? \"Prueba con otro término de búsqueda.\" : (isDrafts ? \"Los borradores que prepares aparecerán aquí.\" : \"Los mensajes que lleguen a \" + escapeHtml(inbox?.email || \"tu cuenta\") + \" aparecerán aquí.\")}</p>\n      </div>\n    `;\n    return;\n  }\n\n  if (isDrafts) {\n    elements.threadList.innerHTML = state.threads.map((draft) => {\n      const id = draft.id || draft.draft_id;\n      const recipients = Array.isArray(draft.to) ? draft.to.join(\", \") : (draft.to || \"Sin destinatario\");\n      const preview = draft.text || draft.subject || \"Borrador sin contenido\";\n      return `\n        <button class=\"thread-row\" data-draft=\"${escapeHtml(id)}\" type=\"button\">\n          <span class=\"sender-avatar\">${escapeHtml(initials(recipients))}</span>\n          <span class=\"thread-content\">\n            <span class=\"thread-topline\">\n              <strong>${escapeHtml(recipients)}</strong>\n              <time>${escapeHtml(formatDate(draft.updated_at || draft.created_at))}</time>\n            </span>\n            <span class=\"thread-subject\">${escapeHtml(draft.subject || \"(Sin asunto)\")}</span>\n            <span class=\"thread-preview\">${escapeHtml(preview).slice(0, 220)}</span>\n          </span>\n        </button>\n      `;\n    }).join(\"\");\n    return;\n  }\n\n  elements.threadList.innerHTML = state.threads.map((thread) => {\n    const id = thread.id || thread.thread_id;\n    const unread = thread.read === false;\n    const selected = id === state.selectedThreadId;\n    const sender = threadSender(thread);\n    const subject = threadSubject(thread);\n    const preview = threadPreview(thread);\n    return `\n      <button class=\"thread-row ${unread ? \"unread\" : \"\"} ${selected ? \"selected\" : \"\"}\" data-thread=\"${escapeHtml(id)}\" type=\"button\" title=\"Un clic: vista previa · doble clic: ampliar\">\n        <span class=\"sender-avatar\">${escapeHtml(initials(sender))}</span>\n        <span class=\"thread-content\">\n          <span class=\"thread-topline\">\n            <strong>${escapeHtml(senderName(sender))}</strong>\n            <time>${escapeHtml(formatDate(threadDate(thread)))}</time>\n          </span>\n          <span class=\"thread-subject\">${escapeHtml(subject)}</span>\n          <span class=\"thread-preview\">${escapeHtml(preview || \"Abrir conversación\")}</span>\n        </span>\n        ${unread ? '<span class=\"unread-dot\" aria-label=\"No leído\"></span>' : \"\"}\n      </button>\n    `;\n  }).join(\"\");\n}\n\nasync function refreshThreads() {\n  const inbox = activeInbox();\n  if (!inbox) return;\n\n  setLoading(true);\n  try {\n    let result;\n    if (state.folder === \"drafts\") {\n      result = await api(\"/api/inboxes/\" + inbox.key + \"/drafts\");\n    } else {\n      const query = new URLSearchParams({ folder: state.folder });\n      if (state.search) query.set(\"q\", state.search);\n      const path = state.search\n        ? \"/api/inboxes/\" + inbox.key + \"/search?\" + query.toString()\n        : \"/api/inboxes/\" + inbox.key + \"/threads?\" + query.toString();\n      result = await api(path);\n    }\n    state.threads = result.data || [];\n    renderThreads();\n    elements.connectionStatus.classList.remove(\"offline\");\n    elements.connectionStatus.innerHTML = \"<i></i> Conectado\";\n\n    if (state.selectedThreadId && !state.threads.some((thread) =>\n      (thread.id || thread.thread_id) === state.selectedThreadId\n    )) {\n      state.selectedThreadId = null;\n      state.selectedThread = null;\n      renderEmptyMessage();\n    } else if (state.selectedThreadId) {\n      const stillSelected = elements.threadList.querySelector('[data-thread=\"' + CSS.escape(state.selectedThreadId) + '\"]');\n      if (stillSelected) stillSelected.classList.add(\"selected\");\n    }\n  } catch (error) {\n    elements.threadList.innerHTML = '<div class=\"list-empty\"><strong>No se pudo cargar el correo</strong><p>' + escapeHtml(error.message) + '</p></div>';\n    elements.connectionStatus.classList.add(\"offline\");\n    elements.connectionStatus.innerHTML = \"<i></i> Sin conexión\";\n  } finally {\n    setLoading(false);\n  }\n}\n\nfunction emailDocument(html) {\n  const parsed = new DOMParser().parseFromString(String(html || \"\"), \"text/html\");\n\n  // Email HTML is untrusted. Strip executable and interactive elements before\n  // serializing it into the sandboxed srcdoc document.\n  parsed.querySelectorAll([\n    \"script\", \"noscript\", \"form\", \"input\", \"button\", \"select\", \"option\",\n    \"textarea\", \"iframe\", \"frame\", \"frameset\", \"object\", \"embed\", \"applet\",\n    \"portal\", \"base\", \"meta[http-equiv='refresh']\",\n    \"meta[http-equiv='content-security-policy']\"\n  ].join(\",\")).forEach((node) => node.remove());\n\n  parsed.querySelectorAll(\"*\").forEach((node) => {\n    [...node.attributes].forEach((attribute) => {\n      const name = attribute.name.toLowerCase();\n      if (\n        name.startsWith(\"on\") ||\n        [\"srcdoc\", \"action\", \"formaction\", \"ping\", \"autofocus\"].includes(name)\n      ) {\n        node.removeAttribute(attribute.name);\n      }\n    });\n\n    if (node.hasAttribute(\"style\")) {\n      node.setAttribute(\"style\", sanitizeEmailCss(node.getAttribute(\"style\")));\n    }\n\n    if (node.hasAttribute(\"href\")) {\n      const safeHref = safeEmailLink(node.getAttribute(\"href\"));\n      if (safeHref) {\n        node.setAttribute(\"href\", safeHref);\n        if (node.tagName === \"A\") {\n          node.setAttribute(\"target\", \"_blank\");\n          node.setAttribute(\"rel\", \"noopener noreferrer\");\n        }\n      } else {\n        node.removeAttribute(\"href\");\n      }\n    }\n\n    if (node.hasAttribute(\"src\")) {\n      const safeSrc = safeEmailImageUrl(node.getAttribute(\"src\"));\n      if (safeSrc) node.setAttribute(\"src\", safeSrc);\n      else node.removeAttribute(\"src\");\n    }\n\n    if (node.hasAttribute(\"srcset\")) {\n      // Keep the normal src as a fallback. The srcset parser's comma grammar\n      // is ambiguous for data URIs, so do not copy untrusted candidates.\n      node.removeAttribute(\"srcset\");\n    }\n\n    if (node.tagName === \"LINK\") {\n      const rel = String(node.getAttribute(\"rel\") || \"\").toLowerCase().split(/\\s+/);\n      const href = safeEmailStylesheetUrl(node.getAttribute(\"href\"));\n      if (!rel.includes(\"stylesheet\") || !href) node.remove();\n      else node.setAttribute(\"href\", href);\n    }\n\n    if (node.tagName === \"STYLE\") {\n      node.textContent = sanitizeEmailCss(node.textContent || \"\");\n    }\n  });\n\n  // These are deliberately low-specificity defaults. Mail-provided inline\n  // styles, typography, table widths and line-height take precedence.\n  const defaults = parsed.createElement(\"style\");\n  defaults.textContent = [\n    // Keep email content inside the iframe without changing table display modes.\n    \":where(*,*::before,*::after){box-sizing:border-box;}\",\n    \":where(html,body){min-height:0 !important;height:auto !important;max-width:100%;}\",\n    \":where(body){width:100%;margin:0;overflow-wrap:anywhere;word-wrap:break-word;}\",\n    \":where(a){max-width:100%;overflow-wrap:anywhere;word-break:break-word;}\",\n    \":where(img){max-width:100% !important;height:auto !important;}\"\n  ].join(\"\");\n  const csp = parsed.createElement(\"meta\");\n  csp.httpEquiv = \"Content-Security-Policy\";\n  csp.content = \"default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; style-src 'unsafe-inline' https:; font-src https: data:; img-src https: data:; media-src https: data:; upgrade-insecure-requests\";\n  const referrer = parsed.createElement(\"meta\");\n  referrer.name = \"referrer\";\n  referrer.content = \"no-referrer\";\n\n  if (!parsed.head) {\n    const head = parsed.createElement(\"head\");\n    parsed.documentElement.insertBefore(head, parsed.body || null);\n  }\n  parsed.head.append(csp, referrer, defaults);\n  return \"<!doctype html>\\n\" + parsed.documentElement.outerHTML;\n}\n\nfunction sanitizeEmailCss(value) {\n  return String(value || \"\")\n    .replace(/expression\\s*\\([^)]*\\)/gi, \"\")\n    .replace(/-moz-binding\\s*:[^;]+;?/gi, \"\")\n    .replace(/url\\(\\s*(['\"]?)\\s*(?:javascript:|vbscript:|data:text\\/html)[^)]*\\)/gi, \"none\")\n    .replace(/http:\\/\\//gi, \"https://\");\n}\n\nfunction safeEmailImageUrl(value) {\n  const raw = String(value || \"\").trim();\n  if (!raw || /^cid:/i.test(raw)) return \"\";\n  if (/^data:image\\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(raw)) return raw;\n  try {\n    const url = new URL(raw.startsWith(\"//\") ? \"https:\" + raw : raw);\n    if (url.protocol === \"http:\") url.protocol = \"https:\";\n    if (url.protocol !== \"https:\") return \"\";\n    return url.href;\n  } catch {\n    return \"\";\n  }\n}\n\nfunction safeEmailStylesheetUrl(value) {\n  const raw = String(value || \"\").trim();\n  try {\n    const url = new URL(raw.startsWith(\"//\") ? \"https:\" + raw : raw);\n    if (url.protocol === \"http:\") url.protocol = \"https:\";\n    return url.protocol === \"https:\" ? url.href : \"\";\n  } catch {\n    return \"\";\n  }\n}\n\nfunction safeEmailLink(value) {\n  const raw = String(value || \"\").trim();\n  if (!raw) return \"\";\n  if (/^(?:mailto:|tel:)/i.test(raw)) return raw;\n  try {\n    const url = new URL(raw.startsWith(\"//\") ? \"https:\" + raw : raw);\n    return [\"https:\", \"http:\"].includes(url.protocol) ? url.href : \"\";\n  } catch {\n    return \"\";\n  }\n}\n\nfunction messageBody(message) {\n  if (message.html) {\n    return '<iframe class=\"email-frame\" sandbox=\"allow-same-origin allow-popups allow-popups-to-escape-sandbox\" title=\"Contenido del correo\" loading=\"lazy\" referrerpolicy=\"no-referrer\" srcdoc=\"' +\n      escapeHtml(emailDocument(message.html)).replace(/&#039;/g, \"&#39;\") + '\"></iframe>';\n  }\n  return '<div class=\"plain-message\">' + escapeHtml(message.text || \"Este mensaje no contiene texto visible.\") + '</div>';\n}\n\nlet emailFrameFitCleanups = [];\n\nfunction stopEmailFrameFits() {\n  emailFrameFitCleanups.forEach((cleanup) => cleanup());\n  emailFrameFitCleanups = [];\n}\n\nfunction fitEmailFrames() {\n  stopEmailFrameFits();\n  elements.messagePane.querySelectorAll(\".email-frame\").forEach((frame) => {\n    let measuredDoc = null;\n    let scheduled = false;\n    let lastObservedWidth = 0;\n\n    const measure = () => {\n      try {\n        const doc = frame.contentDocument;\n        if (!doc || doc !== measuredDoc || !doc.body) return;\n\n        const body = doc.body;\n        const root = doc.documentElement;\n        const visibleWidth = Math.floor(\n          frame.clientWidth || frame.getBoundingClientRect().width || root.clientWidth || 0\n        );\n        if (!visibleWidth) return;\n\n        // Reset before reading overflow so repeated passes never compound zoom.\n        if (body.style.zoom !== \"1\") body.style.zoom = \"1\";\n\n        const contentWidth = Math.ceil(Math.max(\n          body.scrollWidth || 0,\n          root.scrollWidth || 0\n        ));\n        const zoom = contentWidth > visibleWidth\n          ? Math.min(1, visibleWidth / contentWidth)\n          : 1;\n\n        if (zoom < 1) body.style.zoom = String(zoom);\n\n        // Use the rendered body bottom plus its scrollable content, both after zoom.\n        const bodyRect = body.getBoundingClientRect();\n        const renderedHeight = Math.max(\n          bodyRect.bottom || 0,\n          (body.scrollHeight || 0) * zoom,\n          (body.offsetHeight || 0) * zoom\n        );\n        const height = Math.ceil(renderedHeight);\n        const nextHeight = Math.min(Math.max(height, 150), 24000);\n        const currentHeight = Math.round(frame.getBoundingClientRect().height || 0);\n        if (Math.abs(nextHeight - currentHeight) > 2) {\n          frame.style.height = nextHeight + \"px\";\n        }\n      } catch {\n        // Keep the existing size if the browser does not expose the frame.\n      }\n    };\n\n    const scheduleMeasure = () => {\n      if (scheduled) return;\n      scheduled = true;\n      window.requestAnimationFrame(() => {\n        scheduled = false;\n        measure();\n      });\n    };\n\n    const attach = () => {\n      const doc = frame.contentDocument;\n      if (!doc || !doc.body || doc.URL !== \"about:srcdoc\" || doc === measuredDoc) return;\n      measuredDoc = doc;\n\n      try {\n        doc.querySelectorAll(\"img\").forEach((image) => {\n          image.addEventListener(\"load\", scheduleMeasure);\n          image.addEventListener(\"error\", scheduleMeasure);\n        });\n        doc.fonts?.ready?.then(scheduleMeasure).catch(() => {});\n\n        // Observe the iframe's width only; ignore observer calls caused by height changes.\n        if (typeof ResizeObserver !== \"undefined\") {\n          lastObservedWidth = frame.getBoundingClientRect().width || 0;\n          const observer = new ResizeObserver((entries) => {\n            const width = entries[0]?.contentRect?.width || frame.getBoundingClientRect().width || 0;\n            if (Math.abs(width - lastObservedWidth) <= 1) return;\n            lastObservedWidth = width;\n            scheduleMeasure();\n          });\n          observer.observe(frame);\n          emailFrameFitCleanups.push(() => observer.disconnect());\n        }\n\n        window.addEventListener(\"resize\", scheduleMeasure, { passive: true });\n        window.addEventListener(\"orientationchange\", scheduleMeasure, { passive: true });\n        emailFrameFitCleanups.push(() => {\n          window.removeEventListener(\"resize\", scheduleMeasure);\n          window.removeEventListener(\"orientationchange\", scheduleMeasure);\n        });\n        scheduleMeasure();\n      } catch {\n        // The sandbox remains isolated; measurement is best-effort only.\n      }\n    };\n\n    frame.addEventListener(\"load\", attach);\n    if (frame.contentDocument?.readyState === \"complete\") attach();\n  });\n}\nfunction emailSnippet(message) {\n  const source = String(message.text || plainTextFromHtml(message.html || \"\"));\n  const snippet = source.replace(/\\\\s+/g, \" \").trim();\n  return snippet ? snippet.slice(0, 180) : \"Mensaje sin vista previa\";\n}\n\nfunction renderThread(detail) {\n  state.selectedThread = detail;\n  const inbox = activeInbox();\n  const thread = detail.thread || {};\n  const messages = detail.emails || [];\n  const subject = thread.subject || messages[messages.length - 1]?.subject || \"(Sin asunto)\";\n  const latest = messages[messages.length - 1];\n\n  elements.messagePane.innerHTML = `\n    <div class=\"message-toolbar\">\n      <button id=\"back-to-list\" class=\"icon-button message-window-back\" type=\"button\" aria-label=\"Volver a la bandeja\" title=\"Volver a la bandeja\">←</button>\n      <div class=\"message-actions\">\n        <button id=\"open-reply-composer\" class=\"text-action reply-action\" type=\"button\" ${latest ? '' : 'disabled'}>Responder <span aria-hidden=\"true\">↗</span></button>\n        <button class=\"text-action\" data-action=\"archive\" type=\"button\">Archivar</button>\n        <button class=\"text-action\" data-action=\"spam\" type=\"button\">Marcar spam</button>\n        <button class=\"text-action danger-text\" data-action=\"trash\" type=\"button\">Eliminar</button>\n      </div>\n    </div>\n    <div class=\"conversation-heading\">\n      <div class=\"conversation-title-wrap\">\n        <h1>${escapeHtml(subject)}</h1>\n        <span class=\"conversation-account\">Buzón: ${escapeHtml(inbox?.email || \"\")} · ${messages.length} ${messages.length === 1 ? \"mensaje\" : \"mensajes\"}</span>\n      </div>\n      <span class=\"conversation-date\">${escapeHtml(formatFullDate(thread.received_at || latest?.received_at))}</span>\n    </div>\n    <div class=\"messages\">\n      ${messages.map((message, index) => `\n        <details class=\"email-message\" ${index === messages.length - 1 ? \"open\" : \"\"}>\n          <summary class=\"email-message-header email-message-summary\">\n            <span class=\"sender-avatar message-avatar\">${escapeHtml(initials(message.from))}</span>\n            <div class=\"email-sender\">\n              <strong>${escapeHtml(senderName(message.from))}</strong>\n              <span class=\"message-snippet\">${escapeHtml(emailSnippet(message))}</span>\n            </div>\n            <time>${escapeHtml(formatFullDate(message.received_at))}</time>\n          </summary>\n          <div class=\"email-message-content\">\n            <div class=\"email-recipients\">\n              <span>Para: ${escapeHtml(Array.isArray(message.to) ? message.to.join(\", \") : (message.to || inbox?.email || \"\"))}</span>\n            </div>\n            <div class=\"email-body\">${messageBody(message)}</div>\n            ${message.attachments?.length ? `\n              <div class=\"attachments\">\n                ${message.attachments.map((file) => `<span class=\"attachment-chip\">▧ ${escapeHtml(file.filename || \"Archivo adjunto\")}</span>`).join(\"\")}\n              </div>\n            ` : \"\"}\n          </div>\n        </details>\n      `).join(\"\")}\n    </div>\n  `;\n\n  $(\"#back-to-list\")?.addEventListener(\"click\", () => {\n    elements.appShell.classList.remove(\"show-message-mobile\");\n  });\n\n  $(\"#open-reply-composer\")?.addEventListener(\"click\", () => {\n    if (latest) openReplyComposer(inbox, thread, latest);\n  });\n\n  fitEmailFrames();\n  if (window.matchMedia(\"(max-width: 680px)\").matches) {\n    elements.appShell.classList.add(\"show-message-mobile\");\n  }\n}\n\nasync function openThread(threadId) {\n  const inbox = activeInbox();\n  if (!inbox) return;\n  state.selectedThreadId = threadId;\n  elements.threadList.querySelectorAll(\"[data-thread]\").forEach((row) => {\n    row.classList.toggle(\"selected\", row.dataset.thread === threadId);\n  });\n  elements.messagePane.innerHTML = '<div class=\"loading-state message-loading\">Abriendo conversación…</div>';\n\n  try {\n    const detail = await api(\"/api/inboxes/\" + inbox.key + \"/threads/\" + threadId);\n    renderThread(detail);\n\n    if (detail.thread?.read === false) {\n      await api(\"/api/inboxes/\" + inbox.key + \"/threads/\" + threadId, {\n        method: \"PATCH\",\n        body: JSON.stringify({ read: true })\n      });\n      const current = state.threads.find((item) => (item.id || item.thread_id) === threadId);\n      if (current) current.read = true;\n      const selected = elements.threadList.querySelector('[data-thread=\"' + CSS.escape(threadId) + '\"]');\n      selected?.classList.remove(\"unread\");\n      selected?.querySelector(\".unread-dot\")?.remove();\n      const unreadCount = state.threads.filter((item) => item.read === false).length;\n      const unreadText = unreadCount ? String(unreadCount) : \"\";\n      $(\"#unread-count\").textContent = unreadText;\n      $(\"#mobile-unread-count\")?.replaceChildren(document.createTextNode(unreadText));\n    }\n  } catch (error) {\n    elements.messagePane.innerHTML = '<div class=\"list-empty\"><strong>No se pudo abrir el mensaje</strong><p>' + escapeHtml(error.message) + '</p></div>';\n  }\n}\n\nasync function updateThread(action) {\n  const inbox = activeInbox();\n  const threadId = state.selectedThreadId;\n  if (!inbox || !threadId) return;\n\n  const changes = action === \"read\"\n    ? { read: true }\n    : action === \"unread\"\n      ? { read: false }\n      : { folder: action };\n\n  try {\n    await api(\"/api/inboxes/\" + inbox.key + \"/threads/\" + threadId, {\n      method: \"PATCH\",\n      body: JSON.stringify(changes)\n    });\n    showToast(action === \"trash\" ? \"Mensaje eliminado.\" : \"Conversación actualizada.\");\n    state.selectedThreadId = null;\n    state.selectedThread = null;\n    elements.appShell.classList.remove(\"show-message-mobile\");\n    renderEmptyMessage();\n    await refreshThreads();\n  } catch (error) {\n    showToast(error.message, true);\n  }\n}\n\nfunction renderSignaturePreview() {\n  const html = elements.signatureEnabled.checked\n    ? elements.signatureHtml.value\n    : '<p style=\"font:13px Arial;color:#777\">La firma está desactivada.</p>';\n  elements.signaturePreview.srcdoc = '<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src \\'none\\'; img-src https: data:; style-src \\'unsafe-inline\\';\"><style>body{margin:12px;font-family:Arial,sans-serif;color:#222;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>' + html + '</body></html>';\n}\n\nasync function openSignatureSettings() {\n  try {\n    const result = await api(\"/api/signature\");\n    const signature = result.data || result;\n    state.signature = signature;\n    elements.signatureEnabled.checked = signature.enabled !== false;\n    elements.signatureHtml.value = signature.html || \"\";\n    $(\"#signature-error\").textContent = \"\";\n    renderSignaturePreview();\n    elements.signatureModal.classList.remove(\"hidden\");\n  } catch (error) {\n    showToast(\"No se pudo abrir la configuración: \" + error.message, true);\n  }\n}\n\nasync function saveSignatureSettings(event) {\n  event.preventDefault();\n  const button = $(\"#signature-form button[type='submit']\");\n  button.disabled = true;\n  button.textContent = \"Guardando…\";\n  $(\"#signature-error\").textContent = \"\";\n  try {\n    const result = await api(\"/api/signature\", {\n      method: \"POST\",\n      body: JSON.stringify({\n        enabled: elements.signatureEnabled.checked,\n        html: elements.signatureHtml.value\n      })\n    });\n    state.signature = result.data || result;\n    renderComposeSignaturePreview();\n    elements.signatureModal.classList.add(\"hidden\");\n    showToast(\"Firma guardada. Se aplicará automáticamente al enviar.\");\n  } catch (error) {\n    $(\"#signature-error\").textContent = error.message;\n  } finally {\n    button.disabled = false;\n    button.textContent = \"Guardar firma\";\n  }\n}\n\nfunction stripSignatureFromHtml(value) {\n  const holder = document.createElement(\"div\");\n  holder.innerHTML = String(value || \"\");\n  holder.querySelectorAll('[data-renovah2o-signature=\"true\"]').forEach((node) => node.remove());\n  return holder.innerHTML.trim();\n}\n\nfunction plainTextFromHtml(value) {\n  const holder = document.createElement(\"div\");\n  holder.innerHTML = String(value || \"\");\n  holder.querySelectorAll(\"br\").forEach((node) => node.replaceWith(document.createTextNode(\"\\n\")));\n  holder.querySelectorAll(\"p,div,li,tr\").forEach((node) => node.insertAdjacentText(\"beforeend\", \"\\n\"));\n  return (holder.textContent || \"\")\n    .replace(/\\u00a0/g, \" \")\n    .replace(/[ \\t]+\\n/g, \"\\n\")\n    .replace(/\\n{3,}/g, \"\\n\\n\")\n    .trim();\n}\n\nfunction draftHtmlFromText(value) {\n  const body = escapeHtml(value).replace(/\\r?\\n/g, \"<br>\");\n  return body ? \"<p>\" + body + \"</p>\" : \"<p><br></p>\";\n}\n\nfunction renderComposeSignaturePreview() {\n  const bodyNode = elements.composeBody.querySelector(\"[data-email-body]\");\n  if (!bodyNode) return;\n\n  bodyNode.querySelectorAll('[data-renovah2o-signature=\"true\"]').forEach((node) => node.remove());\n\n  const html = state.signature?.enabled !== false ? String(state.signature?.html || \"\") : \"\";\n  if (!html) return;\n\n  const signature = document.createElement(\"div\");\n  signature.setAttribute(\"data-renovah2o-signature\", \"true\");\n  signature.setAttribute(\"contenteditable\", \"false\");\n  signature.setAttribute(\"style\", \"margin-top:24px;padding-top:16px\");\n  signature.innerHTML = html;\n  bodyNode.appendChild(signature);\n}\n\nfunction setComposeEditor(bodyHtml = \"\") {\n  const body = stripSignatureFromHtml(bodyHtml) || \"<p><br></p>\";\n  elements.composeBody.innerHTML = '<div class=\"compose-body-content\" data-email-body contenteditable=\"true\" style=\"font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.55;min-height:220px;outline:none;overflow-wrap:anywhere\">' + body + \"</div>\";\n  renderComposeSignaturePreview();\n}\n\nfunction getComposeContent() {\n  const bodyNode = elements.composeBody.querySelector(\"[data-email-body]\");\n  if (!bodyNode) return { text: \"\", html: \"\" };\n\n  const contentNode = bodyNode.cloneNode(true);\n  contentNode.querySelectorAll('[data-renovah2o-signature=\"true\"]').forEach((node) => node.remove());\n  const html = contentNode.innerHTML.trim();\n\n  return {\n    text: plainTextFromHtml(html),\n    html: '<div data-renova-body=\"true\" style=\"font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.55\">' + html + \"</div>\"\n  };\n}\n\nfunction openComposePage() {\n  elements.composePage.classList.remove(\"hidden\");\n  document.body.classList.add(\"composing\");\n}\n\nfunction configureComposeMode(mode) {\n  const isReply = mode === \"reply\";\n  elements.composeFromWrap.classList.toggle(\"hidden\", isReply);\n  elements.composeToWrap.classList.toggle(\"hidden\", isReply);\n  elements.composeSubjectWrap.classList.toggle(\"hidden\", isReply);\n  elements.composeReplySummary.classList.toggle(\"hidden\", !isReply);\n  elements.replyAllWrap.classList.toggle(\"hidden\", !isReply);\n  $(\"#compose-save\").hidden = !state.activeDraftId;\n  $(\"#compose-submit\").innerHTML = isReply ? 'Enviar respuesta <span>↗</span>' : 'Enviar correo <span>↗</span>';\n}\n\nfunction openCompose() {\n  state.activeDraftId = null;\n  state.originalDraftText = \"\";\n  state.replyContext = null;\n  elements.composeFrom.disabled = false;\n  $(\"#compose-title\").textContent = \"Nuevo correo\";\n  elements.composeFrom.value = state.activeInbox;\n  elements.composeTo.value = \"\";\n  elements.composeCc.value = \"\";\n  elements.composeBcc.value = \"\";\n  setRecipientFieldsExpanded(false);\n  elements.composeSubject.value = \"\";\n  $(\"#compose-error\").textContent = \"\";\n  $(\"#compose-reply-all\").checked = false;\n  configureComposeMode(\"new\");\n  setComposeEditor(\"\");\n  openComposePage();\n  window.setTimeout(() => elements.composeTo.focus(), 50);\n}\n\nfunction openReplyComposer(inbox, thread, latest) {\n  state.activeDraftId = null;\n  state.replyContext = { inboxKey: inbox.key, threadId: thread.id, emailId: latest.id };\n  elements.composeFrom.disabled = true;\n  $(\"#compose-title\").textContent = \"Responder correo\";\n  elements.composeReplySummary.textContent = \"Desde: \" + inbox.email + \"   ·   Para: \" + String(latest.from || \"\").trim();\n  elements.composeCc.value = \"\";\n  elements.composeBcc.value = \"\";\n  setRecipientFieldsExpanded(false);\n  $(\"#compose-error\").textContent = \"\";\n  $(\"#compose-reply-all\").checked = false;\n  configureComposeMode(\"reply\");\n  setComposeEditor(\"\");\n  openComposePage();\n  window.setTimeout(() => elements.composeBody.querySelector(\"[data-email-body]\")?.focus(), 50);\n}\n\nfunction closeCompose() {\n  elements.composePage.classList.add(\"hidden\");\n  document.body.classList.remove(\"composing\");\n  elements.composeFrom.disabled = false;\n  state.replyContext = null;\n}\n\nasync function openDraft(draftId) {\n  const key = state.activeInbox;\n  const result = await api(\"/api/inboxes/\" + key + \"/drafts/\" + encodeURIComponent(draftId));\n  const draft = result.data || result;\n  state.activeDraftId = draft.id || draftId;\n  state.replyContext = null;\n  const bodyHtml = stripSignatureFromHtml(draft.html || draftHtmlFromText(draft.text || \"\"));\n  state.originalDraftText = String(draft.text || plainTextFromHtml(bodyHtml) || \"\");\n  elements.composeFrom.value = key;\n  elements.composeFrom.disabled = true;\n  $(\"#compose-title\").textContent = \"Borrador de correo\";\n  elements.composeTo.value = recipientInputValue(draft.to);\n  elements.composeCc.value = recipientInputValue(draft.cc);\n  elements.composeBcc.value = recipientInputValue(draft.bcc);\n  setRecipientFieldsExpanded(Boolean(parseRecipientInput(draft.cc).length || parseRecipientInput(draft.bcc).length));\n  elements.composeSubject.value = draft.subject || \"\";\n  $(\"#compose-error\").textContent = \"\";\n  configureComposeMode(\"new\");\n  $(\"#compose-save\").hidden = false;\n  setComposeEditor(bodyHtml);\n  openComposePage();\n  window.setTimeout(() => elements.composeBody.querySelector(\"[data-email-body]\")?.focus(), 50);\n}\n\nasync function openDraftFromLocation() {\n  const params = new URLSearchParams(window.location.search);\n  const draftId = params.get(\"draft\");\n  if (!draftId) return;\n  const inboxKey = params.get(\"inbox\") || \"ordenes\";\n  if (!state.inboxes.some((inbox) => inbox.key === inboxKey)) {\n    showToast(\"No encontramos la bandeja del borrador.\", true);\n    return;\n  }\n  state.activeInbox = inboxKey;\n  state.folder = \"drafts\";\n  state.search = \"\";\n  elements.searchInput.value = \"\";\n  elements.clearSearch.classList.add(\"hidden\");\n  renderInboxNav();\n  document.querySelectorAll(\".folder-button, .mobile-folder-button\").forEach((button) => {\n    const active = button.dataset.folder === \"drafts\";\n    button.classList.toggle(\"active\", active);\n    if (active) button.setAttribute(\"aria-current\", \"page\");\n    else button.removeAttribute(\"aria-current\");\n  });\n  renderMobileFolderNav();\n  elements.listTitle.textContent = folderTitle(\"drafts\");\n  history.replaceState({}, \"\", window.location.pathname);\n  await refreshThreads();\n  try {\n    await openDraft(draftId);\n  } catch (error) {\n    showToast(\"No se pudo abrir el borrador: \" + error.message, true);\n  }\n}\n\nasync function saveCurrentDraft(showMessage = true) {\n  if (!state.activeDraftId) return;\n  const to = parseRecipientInput(elements.composeTo.value);\n  const cc = parseRecipientInput(elements.composeCc.value);\n  const bcc = parseRecipientInput(elements.composeBcc.value);\n  const subject = elements.composeSubject.value.trim();\n  const content = getComposeContent();\n  if (!to.length || !subject || !content.text) throw new Error(\"Completa destinatario, asunto y mensaje.\");\n  if (!validRecipientInput([...to, ...cc, ...bcc])) throw new Error(\"Revisa las direcciones de Para, CC y BCC.\");\n  if (to.length + cc.length + bcc.length > 50) throw new Error(\"Puedes incluir hasta 50 destinatarios en total.\");\n  const update = {\n    to,\n    cc,\n    bcc,\n    subject,\n    text: content.text,\n    html: content.html\n  };\n  await api(\"/api/inboxes/\" + state.activeInbox + \"/drafts/\" + state.activeDraftId, {\n    method: \"PATCH\",\n    body: JSON.stringify(update)\n  });\n  state.originalDraftText = content.text;\n  if (showMessage) showToast(\"Borrador guardado.\");\n  await refreshThreads();\n}\n\nasync function submitCompose(event) {\n  event.preventDefault();\n  const button = $(\"#compose-submit\");\n  const content = getComposeContent();\n  const replyContext = state.replyContext;\n  const key = replyContext ? replyContext.inboxKey : (state.activeDraftId ? state.activeInbox : elements.composeFrom.value);\n  const to = parseRecipientInput(elements.composeTo.value);\n  const cc = parseRecipientInput(elements.composeCc.value);\n  const bcc = parseRecipientInput(elements.composeBcc.value);\n  const subject = elements.composeSubject.value.trim();\n\n  $(\"#compose-error\").textContent = \"\";\n  if (!content.text) {\n    $(\"#compose-error\").textContent = \"Escribe el contenido del mensaje antes de enviarlo.\";\n    return;\n  }\n  if (!replyContext && (!to.length || !validRecipientInput(to))) {\n    $(\"#compose-error\").textContent = \"Indica al menos una dirección válida en Para.\";\n    return;\n  }\n  if (!validRecipientInput([...cc, ...bcc])) {\n    $(\"#compose-error\").textContent = \"Revisa las direcciones de CC y BCC.\";\n    return;\n  }\n  if (replyContext && cc.length + bcc.length >= 50) {\n    $(\"#compose-error\").textContent = \"En una respuesta, CC y BCC deben sumar menos de 50 direcciones.\";\n    return;\n  }\n  if (!replyContext && to.length + cc.length + bcc.length > 50) {\n    $(\"#compose-error\").textContent = \"Puedes incluir hasta 50 destinatarios en total.\";\n    return;\n  }\n  if (!replyContext && !subject) {\n    $(\"#compose-error\").textContent = \"Escribe el asunto del correo.\";\n    return;\n  }\n\n  button.disabled = true;\n  button.textContent = \"Enviando…\";\n  try {\n    if (replyContext) {\n      await api(\"/api/inboxes/\" + key + \"/threads/\" + replyContext.threadId + \"/reply/\" + replyContext.emailId, {\n        method: \"POST\",\n        body: JSON.stringify({\n          text: content.text,\n          html: content.html,\n          ...(cc.length ? { cc } : {}),\n          ...(bcc.length ? { bcc } : {}),\n          replyAll: $(\"#compose-reply-all\").checked\n        })\n      });\n      const threadId = replyContext.threadId;\n      closeCompose();\n      showToast(\"Respuesta enviada.\");\n      await openThread(threadId);\n      await refreshThreads();\n    } else if (state.activeDraftId) {\n      await saveCurrentDraft(false);\n      await api(\"/api/inboxes/\" + key + \"/drafts/\" + state.activeDraftId + \"/send\", { method: \"POST\", body: \"{}\" });\n      state.activeDraftId = null;\n      closeCompose();\n      state.folder = \"sent\";\n      document.querySelectorAll(\".folder-button, .mobile-folder-button\").forEach((item) => {\n        const active = item.dataset.folder === \"sent\";\n        item.classList.toggle(\"active\", active);\n        if (active) item.setAttribute(\"aria-current\", \"page\");\n        else item.removeAttribute(\"aria-current\");\n      });\n      renderMobileFolderNav();\n      elements.listTitle.textContent = folderTitle(\"sent\");\n      state.activeInbox = key;\n      showToast(\"Correo enviado desde \" + (activeInbox()?.email || key) + \".\");\n      await refreshThreads();\n    } else {\n      await api(\"/api/inboxes/\" + key + \"/send\", {\n        method: \"POST\",\n        body: JSON.stringify({ to, cc, bcc, subject, text: content.text, html: content.html })\n      });\n      state.activeInbox = key;\n      closeCompose();\n      showToast(\"Correo enviado.\");\n      await refreshThreads();\n    }\n  } catch (error) {\n    $(\"#compose-error\").textContent = error.message;\n  } finally {\n    button.disabled = false;\n    button.innerHTML = replyContext ? 'Enviar respuesta <span>↗</span>' : 'Enviar correo <span>↗</span>';\n  }\n}\n\nasync function initialize() {\n  try {\n    const session = await api(\"/api/session\");\n    if (!session.authenticated) {\n      showLogin();\n      return;\n    }\n\n    await startApp();\n  } catch {\n    showLogin();\n  }\n}\n\nasync function startApp() {\n  showApp();\n  const result = await api(\"/api/inboxes\");\n  state.inboxes = result.data || [];\n  renderInboxNav();\n  try {\n    const signatureResult = await api(\"/api/signature\");\n    state.signature = signatureResult.data || state.signature;\n  } catch (error) {\n    console.error(\"No se pudo cargar la firma predeterminada:\", error);\n  }\n  await refreshThreads();\n  await openDraftFromLocation();\n\n  window.clearInterval(window.mailRefreshTimer);\n  window.mailRefreshTimer = window.setInterval(() => {\n    if (!document.hidden && !elements.appShell.classList.contains(\"hidden\")) {\n      refreshThreads();\n    }\n  }, 60000);\n}\n\nelements.loginForm.addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const button = elements.loginForm.querySelector('button[type=\"submit\"]');\n  button.disabled = true;\n  button.textContent = \"Verificando…\";\n  elements.loginError.textContent = \"\";\n\n  try {\n    await api(\"/api/login\", {\n      method: \"POST\",\n      body: JSON.stringify({ password: elements.loginPassword.value })\n    });\n    await startApp();\n  } catch (error) {\n    elements.loginError.textContent = error.message;\n  } finally {\n    button.disabled = false;\n    button.textContent = \"Entrar\";\n  }\n});\n\nasync function selectInbox(button) {\n  if (!button) return;\n  state.activeInbox = button.dataset.inbox;\n  state.selectedThreadId = null;\n  state.selectedThread = null;\n  state.search = \"\";\n  elements.searchInput.value = \"\";\n  elements.clearSearch.classList.add(\"hidden\");\n  renderInboxNav();\n  elements.mobileInboxMenu?.classList.add(\"hidden\");\n  elements.mobileInboxButton?.setAttribute(\"aria-expanded\", \"false\");\n  renderEmptyMessage();\n  await refreshThreads();\n  elements.appShell.classList.remove(\"show-message-mobile\");\n}\n\nelements.inboxNav.addEventListener(\"click\", (event) => {\n  selectInbox(event.target.closest(\"[data-inbox]\"));\n});\n\nelements.mobileInboxNav?.addEventListener(\"click\", (event) => {\n  selectInbox(event.target.closest(\"[data-inbox]\"));\n});\n\nelements.mobileInboxButton?.addEventListener(\"click\", () => {\n  const isOpen = !elements.mobileInboxMenu.classList.contains(\"hidden\");\n  elements.mobileInboxMenu.classList.toggle(\"hidden\", isOpen);\n  elements.mobileInboxButton.setAttribute(\"aria-expanded\", String(!isOpen));\n});\n\ndocument.addEventListener(\"click\", (event) => {\n  if (!event.target.closest(\".brand\") && !event.target.closest(\"#mobile-inbox-menu\")) {\n    elements.mobileInboxMenu?.classList.add(\"hidden\");\n    elements.mobileInboxButton?.setAttribute(\"aria-expanded\", \"false\");\n  }\n});\n\ndocument.addEventListener(\"keydown\", (event) => {\n  if (event.key === \"Escape\") {\n    elements.mobileInboxMenu?.classList.add(\"hidden\");\n    elements.mobileInboxButton?.setAttribute(\"aria-expanded\", \"false\");\n  }\n});\n\ndocument.querySelectorAll(\".folder-button\").forEach((button) => {\n  button.addEventListener(\"click\", () => {\n    elements.appShell.classList.remove(\"show-message-mobile\");\n    setFolder(button.dataset.folder);\n  });\n});\n\nelements.mobileFolderNav?.addEventListener(\"click\", (event) => {\n  const button = event.target.closest(\"[data-folder]\");\n  if (!button) return;\n  elements.appShell.classList.remove(\"show-message-mobile\");\n  elements.mobileInboxMenu.classList.add(\"hidden\");\n  elements.mobileInboxButton.setAttribute(\"aria-expanded\", \"false\");\n  setFolder(button.dataset.folder);\n});\n\nelements.threadList.addEventListener(\"click\", (event) => {\n  const draftButton = event.target.closest(\"[data-draft]\");\n  if (draftButton) {\n    openDraft(draftButton.dataset.draft).catch((error) => showToast(error.message, true));\n    return;\n  }\n  const button = event.target.closest(\"[data-thread]\");\n  if (button && event.detail < 2) {\n    openThread(button.dataset.thread);\n  }\n});\n\nelements.threadList.addEventListener(\"dblclick\", (event) => {\n  const button = event.target.closest(\"[data-thread]\");\n  if (!button) return;\n\n  // The first click has already loaded the preview in the reading pane.\n  // A double click simply expands that same pane in the current page.\n  elements.appShell.classList.add(\"show-message-mobile\");\n});\n\nelements.messagePane.addEventListener(\"click\", (event) => {\n  const action = event.target.closest(\"[data-action]\")?.dataset.action;\n  if (action) updateThread(action);\n});\n\nelements.searchInput.addEventListener(\"input\", () => {\n  state.search = elements.searchInput.value.trim();\n  elements.clearSearch.classList.toggle(\"hidden\", !state.search);\n  window.clearTimeout(state.searchTimer);\n  state.searchTimer = window.setTimeout(refreshThreads, 350);\n});\n\nelements.clearSearch.addEventListener(\"click\", () => {\n  elements.searchInput.value = \"\";\n  state.search = \"\";\n  elements.clearSearch.classList.add(\"hidden\");\n  refreshThreads();\n});\n\n$(\"#refresh-button\").addEventListener(\"click\", refreshThreads);\nfunction sanitizePastedHtml(value) {\n  const template = document.createElement(\"template\");\n  template.innerHTML = String(value || \"\");\n  const allowedTags = new Set([\"A\",\"B\",\"STRONG\",\"I\",\"EM\",\"U\",\"S\",\"P\",\"DIV\",\"SPAN\",\"BR\",\"HR\",\"UL\",\"OL\",\"LI\",\"BLOCKQUOTE\",\"H1\",\"H2\",\"H3\",\"H4\",\"H5\",\"H6\",\"TABLE\",\"THEAD\",\"TBODY\",\"TFOOT\",\"TR\",\"TD\",\"TH\",\"IMG\"]);\n  const allowedAttributes = new Set([\"style\",\"href\",\"src\",\"alt\",\"title\",\"width\",\"height\",\"colspan\",\"rowspan\",\"border\",\"cellpadding\",\"cellspacing\",\"align\",\"valign\",\"bgcolor\",\"class\",\"dir\"]);\n  const clean = (node) => {\n    if (node.nodeType !== Node.ELEMENT_NODE) {\n      if (node.nodeType === Node.COMMENT_NODE) node.remove();\n      return;\n    }\n    if ([\"SCRIPT\",\"STYLE\",\"IFRAME\",\"OBJECT\",\"EMBED\",\"SVG\",\"MATH\"].includes(node.tagName)) {\n      node.remove();\n      return;\n    }\n    if (!allowedTags.has(node.tagName)) {\n      const parent = node.parentNode;\n      if (!parent) return;\n      while (node.firstChild) parent.insertBefore(node.firstChild, node);\n      node.remove();\n      return;\n    }\n    [...node.attributes].forEach((attribute) => {\n      const name = attribute.name.toLowerCase();\n      const value = attribute.value.trim();\n      if (name.startsWith(\"on\") || !allowedAttributes.has(name)) {\n        node.removeAttribute(attribute.name);\n      } else if ((name === \"href\" || name === \"src\") && !/^(https?:|mailto:|tel:|data:image\\/(?:png|gif|jpe?g|webp);base64,)/i.test(value)) {\n        node.removeAttribute(attribute.name);\n      } else if (name === \"style\" && /(url\\s*\\(|expression\\s*\\(|javascript:|@import|behavior\\s*:)/i.test(value)) {\n        node.removeAttribute(attribute.name);\n      }\n    });\n    [...node.childNodes].forEach(clean);\n  };\n  [...template.content.childNodes].forEach(clean);\n  return template.innerHTML;\n}\n\n$(\"#compose-body\").addEventListener(\"paste\", (event) => {\n  event.preventDefault();\n  const html = event.clipboardData?.getData(\"text/html\") || \"\";\n  if (html) {\n    document.execCommand(\"insertHTML\", false, sanitizePastedHtml(html));\n    return;\n  }\n  const plainText = event.clipboardData?.getData(\"text/plain\") || \"\";\n  document.execCommand(\"insertText\", false, plainText);\n});\n\ndocument.querySelectorAll(\"[data-editor-command]\").forEach((button) => {\n  button.addEventListener(\"mousedown\", (event) => event.preventDefault());\n  button.addEventListener(\"click\", () => {\n    const command = button.dataset.editorCommand;\n    if (command === \"createLink\") {\n      const url = window.prompt(\"Dirección del enlace (URL):\");\n      if (url && /^https?:\\/\\//i.test(url)) document.execCommand(command, false, url);\n      return;\n    }\n    document.execCommand(command, false);\n    elements.composeBody.querySelector(\"[data-email-body]\")?.focus();\n  });\n});\n$(\"#signature-settings-button\").addEventListener(\"click\", openSignatureSettings);\n$(\"#signature-form\").addEventListener(\"submit\", saveSignatureSettings);\nelements.signatureHtml.addEventListener(\"input\", renderSignaturePreview);\nelements.signatureEnabled.addEventListener(\"change\", renderSignaturePreview);\ndocument.querySelectorAll(\"[data-close-signature]\").forEach((button) => {\n  button.addEventListener(\"click\", () => elements.signatureModal.classList.add(\"hidden\"));\n});\n$(\"#compose-button\").addEventListener(\"click\", openCompose);\nelements.composeRecipientToggle.addEventListener(\"click\", () => {\n  const expanded = elements.composeRecipientToggle.getAttribute(\"aria-expanded\") === \"true\";\n  setRecipientFieldsExpanded(!expanded);\n});\n$(\"#compose-form\").addEventListener(\"submit\", submitCompose);\n$(\"#compose-save\").addEventListener(\"click\", async () => {\n  const button = $(\"#compose-save\");\n  button.disabled = true;\n  try {\n    await saveCurrentDraft(true);\n  } catch (error) {\n    $(\"#compose-error\").textContent = error.message;\n  } finally {\n    button.disabled = false;\n  }\n});\n\ndocument.querySelectorAll(\"[data-close-compose]\").forEach((button) => {\n  button.addEventListener(\"click\", closeCompose);\n});\n\n$(\"#logout-button\").addEventListener(\"click\", async () => {\n  try {\n    await api(\"/api/logout\", { method: \"POST\", body: \"{}\" });\n  } catch {\n    // The cookie is cleared on the server when the logout call succeeds.\n  }\n  showLogin();\n});\n\ninitialize();\n","contentType":"application/javascript; charset=utf-8","cache":"no-cache"},"/styles.css":{"body":":root {\n  --ink: #111111;\n  --muted: #737373;\n  --line: #e9e9e9;\n  --surface: #ffffff;\n  --surface-soft: #f7f7f7;\n  --brand: #111111;\n  --accent: #0071e3;\n  --accent-soft: #edf5ff;\n  --danger: #c83b3b;\n  --shadow: 0 18px 60px rgba(0, 0, 0, .12);\n  font-family: Inter, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif;\n}\n\n* { box-sizing: border-box; }\nhtml, body { width: 100%; min-height: 100%; margin: 0; }\nbody { background: #f4f4f4; color: var(--ink); font-size: 14px; }\nbutton, input, select, textarea { font: inherit; }\nbutton { cursor: pointer; }\n.hidden { display: none !important; }\n.muted { color: var(--muted); }\n.small-text { font-size: 12px; }\n.eyebrow { margin: 0 0 7px; color: #898989; font-size: 10px; font-weight: 750; letter-spacing: .14em; }\n.form-error { min-height: 17px; margin: 8px 0 0; color: var(--danger); font-size: 12px; }\n\n.login-screen {\n  min-height: 100vh;\n  display: grid;\n  place-items: center;\n  padding: 24px;\n  background: radial-gradient(circle at 50% 0, #e9e9e9 0, #f5f5f5 52%, #eeeeee 100%);\n}\n.login-card {\n  width: min(100%, 410px);\n  padding: 42px;\n  border: 1px solid #ededed;\n  border-radius: 22px;\n  background: #fff;\n  box-shadow: var(--shadow);\n}\n.brand-mark {\n  width: 48px;\n  height: 48px;\n  display: grid;\n  place-items: center;\n  border-radius: 14px;\n  background: #111;\n  color: #fff;\n  font-family: Georgia, serif;\n  font-size: 29px;\n  font-weight: 700;\n}\n.brand-mark.small { width: 36px; height: 36px; border-radius: 10px; font-size: 22px; }\n.login-card .brand-mark { margin-bottom: 28px; }\n.login-card .eyebrow { margin-bottom: 8px; color: #555; }\n.login-card h1 { margin: 0; font-size: 26px; letter-spacing: -.04em; }\n.login-card > .muted { margin: 10px 0 30px; line-height: 1.6; }\n.login-card label, .compose-card label { display: block; margin: 16px 0 7px; color: #4c4c4c; font-size: 12px; font-weight: 650; }\n.login-card input, .compose-card input, .compose-card select, .compose-card textarea {\n  width: 100%;\n  border: 1px solid #dedede;\n  border-radius: 9px;\n  background: #fff;\n  color: #111;\n  outline: none;\n  padding: 12px 13px;\n  transition: border-color .15s, box-shadow .15s;\n}\n.login-card input:focus, .compose-card input:focus, .compose-card select:focus, .compose-card textarea:focus {\n  border-color: var(--accent);\n  box-shadow: 0 0 0 3px rgba(0, 113, 227, .1);\n}\n.login-card .button { margin-top: 20px; }\n.login-foot { margin: 28px 0 0; color: #999; font-size: 11px; text-align: center; }\n\n.button {\n  min-height: 40px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 9px;\n  padding: 0 16px;\n  border: 1px solid transparent;\n  border-radius: 9px;\n  font-size: 13px;\n  font-weight: 650;\n  transition: transform .15s, background .15s, opacity .15s;\n}\n.button:active { transform: translateY(1px); }\n.button:disabled { cursor: wait; opacity: .6; }\n.button-primary { background: var(--brand); color: white; }\n.button-primary:hover { background: #2a2a2a; }\n.full-width { width: 100%; }\n\n.app-shell { min-height: 100vh; display: flex; flex-direction: column; }\n.topbar {\n  height: 68px;\n  display: flex;\n  flex-shrink: 0;\n  align-items: center;\n  justify-content: space-between;\n  padding: 0 25px;\n  border-bottom: 1px solid #e6e6e6;\n  background: #fff;\n}\n.brand { display: flex; align-items: center; gap: 11px; }\n.brand > div:last-child { display: flex; flex-direction: column; gap: 1px; }\n.brand strong { font-size: 14px; letter-spacing: -.02em; }\n.brand span { color: #777; font-size: 11px; }\n.topbar-actions { display: flex; align-items: center; gap: 14px; }\n.connection-status { display: inline-flex; align-items: center; gap: 7px; color: #777; font-size: 11px; }\n.connection-status i, .secure-dot { width: 7px; height: 7px; display: inline-block; border-radius: 50%; background: #2eaa69; }\n.connection-status.busy i { background: #e4a22d; }\n.connection-status.offline i { background: #d34d4d; }\n.icon-button {\n  width: 36px;\n  height: 36px;\n  display: inline-grid;\n  place-items: center;\n  border: 0;\n  border-radius: 8px;\n  background: transparent;\n  color: #555;\n  font-size: 20px;\n}\n.icon-button:hover { background: #f1f1f1; color: #111; }\n.icon-button svg, .search-wrap svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }\n\n.workspace {\n  min-height: 0;\n  flex: 1;\n  display: grid;\n  grid-template-columns: 230px minmax(300px, 360px) minmax(0, 1fr);\n}\n.sidebar {\n  min-height: calc(100vh - 68px);\n  display: flex;\n  flex-direction: column;\n  padding: 27px 14px 16px;\n  border-right: 1px solid #e7e7e7;\n  background: #fbfbfb;\n}\n.sidebar-label { padding: 0 10px; color: #9a9a9a; font-size: 9px; font-weight: 750; letter-spacing: .14em; }\n.inbox-nav { display: grid; gap: 4px; margin: 12px 0 18px; }\n.inbox-item {\n  min-width: 0;\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  padding: 9px 8px;\n  border: 0;\n  border-radius: 9px;\n  background: transparent;\n  color: #222;\n  text-align: left;\n}\n.inbox-item:hover { background: #f1f1f1; }\n.inbox-item.active { background: #ececec; }\n.inbox-avatar, .sender-avatar {\n  width: 34px;\n  height: 34px;\n  display: grid;\n  flex: 0 0 auto;\n  place-items: center;\n  border-radius: 50%;\n  background: #efefef;\n  color: #333;\n  font-size: 10px;\n  font-weight: 750;\n}\n.inbox-copy { min-width: 0; flex: 1; display: grid; gap: 3px; }\n.inbox-copy strong { overflow: hidden; font-size: 12px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }\n.inbox-copy small { overflow: hidden; color: #888; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }\n.inbox-arrow { color: #a0a0a0; font-size: 17px; }\n.sidebar-divider { height: 1px; margin: 0 7px 20px; background: #e8e8e8; }\n.folder-nav { display: grid; gap: 3px; margin-top: 11px; }\n.folder-button {\n  min-height: 38px;\n  display: flex;\n  align-items: center;\n  gap: 11px;\n  padding: 0 11px;\n  border: 0;\n  border-radius: 8px;\n  background: transparent;\n  color: #626262;\n  font-size: 12px;\n  text-align: left;\n}\n.folder-button:hover { background: #f1f1f1; color: #111; }\n.folder-button.active { background: #ededed; color: #111; font-weight: 700; }\n.folder-icon { width: 16px; color: #777; font-size: 15px; text-align: center; }\n.count { margin-left: auto; color: #888; font-size: 10px; }\n.sidebar-bottom { display: flex; align-items: center; gap: 8px; margin: auto 8px 0; padding-top: 24px; color: #929292; font-size: 10px; }\n\n.thread-list-pane {\n  min-width: 0;\n  height: calc(100vh - 68px);\n  display: flex;\n  flex-direction: column;\n  border-right: 1px solid #e6e6e6;\n  background: #fff;\n}\n.list-heading { display: flex; align-items: end; justify-content: space-between; padding: 26px 21px 16px; }\n.list-heading h1 { margin: 0; font-size: 22px; font-weight: 720; letter-spacing: -.045em; }\n.search-wrap {\n  height: 38px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin: 0 16px 12px;\n  padding: 0 10px;\n  border: 1px solid #e8e8e8;\n  border-radius: 8px;\n  background: #fafafa;\n  color: #8a8a8a;\n}\n.search-wrap input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: #222; font-size: 12px; }\n.search-wrap input::placeholder { color: #a0a0a0; }\n.clear-search { border: 0; background: transparent; color: #888; font-size: 19px; }\n.thread-list { min-height: 0; flex: 1; overflow-y: auto; border-top: 1px solid #f0f0f0; }\n.thread-row {\n  position: relative;\n  width: 100%;\n  display: flex;\n  align-items: flex-start;\n  gap: 11px;\n  padding: 15px 16px;\n  border: 0;\n  border-bottom: 1px solid #f0f0f0;\n  background: #fff;\n  color: #222;\n  text-align: left;\n}\n.thread-row:hover { background: #fafafa; }\n.thread-row.selected { background: #f1f6fd; }\n.thread-row.unread { background: #fcfdff; }\n.thread-row.unread .thread-topline strong, .thread-row.unread .thread-subject { color: #111; font-weight: 750; }\n.thread-content { min-width: 0; flex: 1; display: grid; gap: 5px; }\n.thread-topline { min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.thread-topline strong { overflow: hidden; font-size: 12px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }\n.thread-topline time { flex: 0 0 auto; color: #999; font-size: 10px; }\n.thread-subject { overflow: hidden; color: #333; font-size: 11px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }\n.thread-preview { overflow: hidden; color: #999; font-size: 11px; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }\n.unread-dot { width: 7px; height: 7px; flex: 0 0 auto; margin: 14px 2px 0 0; border-radius: 50%; background: var(--accent); }\n.list-footer { min-height: 9px; }\n.list-empty { margin: auto; padding: 45px 25px; color: #888; text-align: center; }\n.list-empty strong { display: block; color: #333; font-size: 13px; }\n.list-empty p { max-width: 240px; margin: 8px auto 0; font-size: 11px; line-height: 1.6; }\n.list-empty-icon { display: block; margin-bottom: 13px; color: #c2c2c2; font-size: 28px; }\n.loading-state { padding: 34px 18px; color: #999; font-size: 12px; text-align: center; }\n\n.message-pane { width: 100%; min-width: 0; height: calc(100vh - 68px); overflow-y: auto; background: #fff; }\n.empty-message { max-width: 390px; margin: 0 auto; padding: 170px 26px 30px; color: #888; text-align: center; }\n.empty-icon { width: 60px; height: 60px; display: grid; place-items: center; margin: 0 auto 20px; border: 1px solid #e8e8e8; border-radius: 20px; color: #999; font-size: 27px; }\n.empty-message h2 { margin: 0; color: #333; font-size: 17px; letter-spacing: -.03em; }\n.empty-message p { margin: 9px auto 0; font-size: 12px; line-height: 1.7; }\n.message-toolbar { min-height: 58px; display: flex; align-items: center; justify-content: flex-end; padding: 0 25px; border-bottom: 1px solid #eee; }\n#back-to-list { display: none; }\n.app-shell.show-message-mobile #back-to-list { display: inline-grid; }\n.message-actions { display: flex; align-items: center; gap: 7px; }\n.reply-action { color: #0071e3; font-weight: 700; }\n.reply-action:hover { background: rgba(0,113,227,.08); color: #005bb8; }\n.reply-action:disabled { opacity: .4; cursor: not-allowed; }\n.text-action { padding: 8px 10px; border: 0; border-radius: 7px; background: transparent; color: #686868; font-size: 11px; }\n.text-action:hover { background: #f4f4f4; color: #111; }\n.danger-text { color: #b94b4b; }\n.conversation-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; padding: 26px 30px 21px; border-bottom: 1px solid #eee; }\n.conversation-heading h1 { margin: 0 0 8px; font-size: 21px; font-weight: 700; letter-spacing: -.045em; overflow-wrap: anywhere; }\n.conversation-account { color: #666; font-size: 11px; }\n.conversation-date { color: #999; font-size: 10px; }\n.conversation-date { flex: 0 0 auto; padding-top: 7px; }\n.messages { width: 100%; min-width: 0; padding: 0 14px; }\n.email-message { width: 100%; min-width: 0; padding: 0; border-bottom: 1px solid #eee; }\n.email-message-summary { min-height: 70px; padding: 17px 0; cursor: pointer; list-style: none; }\n.email-message-summary::-webkit-details-marker { display: none; }\n.email-message-summary::marker { content: \"\"; }\n.email-message-summary:hover { background: #fafafa; }\n.email-message[open] .message-snippet { display: none; }\n.email-message-content { width: 100%; min-width: 0; padding: 0 0 25px 45px; }\n.email-message-header { display: flex; align-items: center; gap: 10px; }\n.message-avatar { width: 35px; height: 35px; background: #f0f0f0; }\n.email-sender { min-width: 0; flex: 1; display: grid; gap: 3px; }\n.email-sender strong { overflow: hidden; color: #222; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }\n.email-sender span { overflow: hidden; color: #999; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }\n.email-message-header time { flex: 0 0 auto; color: #999; font-size: 10px; }\n.email-recipients { margin: 0 0 14px; color: #999; font-size: 10px; }\n.email-body { width: 100%; min-width: 0; margin-left: 0; color: #333; font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }\n.email-frame { width: 100%; min-height: 150px; border: 0; background: #fff; }\n.plain-message { white-space: pre-wrap; overflow-wrap: anywhere; }\n.attachments { display: flex; flex-wrap: wrap; gap: 7px; margin: 16px 0 0 45px; }\n.attachment-chip { padding: 7px 9px; border: 1px solid #e5e5e5; border-radius: 7px; color: #666; font-size: 10px; }\n.reply-composer { margin: 23px 30px 34px; padding: 17px; border: 1px solid #e6e6e6; border-radius: 11px; background: #fbfbfb; }\n.reply-heading { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 11px; }\n.reply-heading strong { font-size: 12px; }\n.reply-heading span { color: #999; font-size: 10px; }\n.reply-composer textarea { width: 100%; resize: vertical; padding: 12px; border: 1px solid #e4e4e4; border-radius: 8px; outline: 0; background: #fff; font-size: 12px; line-height: 1.6; }\n.reply-composer textarea:focus { border-color: #aaa; }\n.reply-footer { display: flex; align-items: center; justify-content: space-between; gap: 15px; margin-top: 10px; }\n.reply-all-label { display: inline-flex; align-items: center; gap: 6px; color: #888; font-size: 10px; }\n.reply-footer .button { min-height: 36px; }\n\n.modal { position: fixed; z-index: 20; inset: 0; display: grid; place-items: center; padding: 20px; }\n.modal-backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, .38); backdrop-filter: blur(3px); }\n.compose-card { position: relative; width: min(100%, 610px); max-height: min(92vh, 800px); overflow-y: auto; padding: 24px; border-radius: 16px; background: #fff; box-shadow: var(--shadow); }\n.compose-header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 14px; border-bottom: 1px solid #eee; }\n.compose-header h2 { margin: 0; font-size: 20px; letter-spacing: -.04em; }\n.compose-card form { padding-top: 4px; }\n.compose-card textarea { resize: vertical; min-height: 160px; line-height: 1.6; }\n.compose-actions { display: flex; align-items: center; justify-content: space-between; gap: 15px; margin-top: 16px; }\n.toast { position: fixed; z-index: 50; right: 24px; bottom: 24px; max-width: min(90vw, 360px); padding: 12px 16px; border-radius: 9px; background: #171717; color: #fff; box-shadow: var(--shadow); font-size: 12px; opacity: 0; pointer-events: none; transform: translateY(8px); transition: opacity .2s, transform .2s; }\n.toast.visible { opacity: 1; transform: translateY(0); }\n.toast.error { background: #a62e2e; }\n.mobile-only { display: none; }\n.message-loading { padding-top: 120px; }\n\n/* Desktop reading mode: hide navigation panes and use the full workspace for the email. */\n@media (min-width: 681px) {\n  .app-shell.show-message-mobile .workspace {\n    grid-template-columns: minmax(0, 1fr);\n  }\n  .app-shell.show-message-mobile .sidebar,\n  .app-shell.show-message-mobile #thread-list-pane {\n    display: none;\n  }\n  .app-shell.show-message-mobile .message-pane {\n    display: block;\n    width: 100%;\n    height: calc(100vh - 68px);\n    min-height: 0;\n    overflow-y: auto;\n  }\n  .app-shell.show-message-mobile .message-toolbar {\n    justify-content: space-between;\n    padding-right: 25px;\n    padding-left: 18px;\n  }\n  .app-shell.show-message-mobile .message-toolbar .mobile-only {\n    display: inline-grid;\n  }\n  .app-shell.show-message-mobile .messages {\n    padding-right: 24px;\n    padding-left: 24px;\n  }\n  .app-shell.show-message-mobile .conversation-heading {\n    padding-right: 24px;\n    padding-left: 24px;\n  }\n}\n\n@media (max-width: 900px) {\n  .workspace { grid-template-columns: 205px minmax(280px, 330px) minmax(0, 1fr); }\n  .sidebar { padding-right: 10px; padding-left: 10px; }\n  .topbar { padding: 0 16px; }\n  .messages { padding: 0 14px; }\n  .conversation-heading { padding: 23px 22px 18px; }\n  .reply-composer { margin-right: 22px; margin-left: 22px; }\n}\n\n@media (max-width: 680px) {\n  .topbar { height: 60px; padding: 0 12px; }\n  .brand strong { font-size: 12px; }\n  .topbar-actions { gap: 5px; }\n  .connection-status { display: none; }\n  #compose-button { min-height: 36px; padding: 0 11px; font-size: 11px; }\n  #compose-button span { display: none; }\n  .workspace { position: relative; min-height: calc(100vh - 60px); display: block; }\n  .sidebar { display: none; }\n  .thread-list-pane { width: 100%; height: calc(100vh - 60px); border-right: 0; }\n  .message-pane { position: absolute; z-index: 4; inset: 0; display: none; height: calc(100vh - 60px); }\n  .show-message-mobile .thread-list-pane { display: none; }\n  .show-message-mobile .message-pane { display: block; }\n  .mobile-only { display: inline-grid; }\n  .message-toolbar { justify-content: space-between; padding: 0 12px; }\n  .message-actions { gap: 2px; flex-wrap: nowrap; }\n  .message-actions .text-action { white-space: nowrap; padding-right: 6px; padding-left: 6px; }\n  .message-actions .reply-action span { display: none; }\n  .text-action { padding: 8px 7px; font-size: 10px; }\n  .conversation-heading { display: block; padding: 22px 17px 16px; }\n  .conversation-heading h1 { font-size: 19px; }\n  .conversation-date { display: block; padding-top: 10px; }\n  .message-pane { width: 100%; min-width: 0; overflow-x: hidden; }\n  .messages { width: 100%; min-width: 0; padding: 0 10px; }\n  .email-message { width: 100%; min-width: 0; padding: 18px 0 20px; }\n  .email-message-content { width: 100%; min-width: 0; padding: 0 0 20px; }\n  .email-body { width: 100%; min-width: 0; margin: 0; overflow-x: hidden; }\n  .email-frame { width: 100%; max-width: 100%; min-width: 0; }\n  .email-message-header time { max-width: 110px; white-space: normal; text-align: right; }\n  .email-recipients { margin-left: 0; }\n  .attachments { margin-left: 0; }\n  .reply-composer { margin: 18px 12px 24px; padding: 13px; }\n  .reply-heading { display: grid; gap: 4px; }\n  .empty-message { padding-top: 130px; }\n  .login-card { padding: 30px 24px; }\n  .compose-card { padding: 18px; }\n  .compose-actions { align-items: flex-end; flex-direction: column; }\n  .compose-actions .button { width: 100%; }\n  .toast { right: 12px; bottom: 12px; }\n}\n\n.signature-card { width: min(100%, 760px); }\n.signature-card form { padding-top: 10px; }\n.signature-toggle { display:flex; align-items:flex-start; gap:11px; margin:8px 0 18px; padding:13px 14px; border:1px solid #e6e6e6; border-radius:9px; background:#fafafa; cursor:pointer; }\n.signature-toggle input { width:17px; height:17px; flex:0 0 auto; margin:2px 0 0; accent-color:var(--accent); }\n.signature-toggle span { display:grid; gap:5px; }\n.signature-toggle strong { color:#222; font-size:12px; }\n.signature-toggle small { color:#777; font-size:11px; line-height:1.5; }\n#signature-html { min-height:230px; resize:vertical; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; line-height:1.5; }\n.signature-preview-wrap { margin-top:16px; border:1px solid #e7e7e7; border-radius:10px; overflow:hidden; background:#fff; }\n.signature-preview-heading { padding:10px 13px; border-bottom:1px solid #e7e7e7; color:#777; font-size:10px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; }\n#signature-preview { display:block; width:100%; height:330px; border:0; background:#fff; }\n@media (max-width:680px) {\n  #signature-settings-button { width:32px; height:32px; }\n  .signature-card { max-height:94vh; padding:17px; }\n  #signature-preview { height:260px; }\n}\n\n/* Visual email composer */\n.compose-card-wide { width:min(100%, 860px); max-height:min(94vh, 980px); }\n.compose-card-wide form { padding-top:8px; }\n.compose-card-wide label { margin-top:13px; }\n.compose-reply-summary { margin:13px 0 17px; padding:12px 13px; border:1px solid #e7e7e7; border-radius:9px; background:#fafafa; color:#555; font-size:12px; line-height:1.55; overflow-wrap:anywhere; }\n.editor-heading { display:flex; justify-content:space-between; align-items:baseline; gap:10px; margin-top:15px; }\n.editor-heading label { margin:0 0 7px; color:#4c4c4c; font-size:12px; font-weight:650; }\n.editor-toolbar { display:flex; align-items:center; gap:5px; padding:7px 9px; border:1px solid #dedede; border-bottom:0; border-radius:9px 9px 0 0; background:#f7f7f7; }\n.editor-toolbar button { width:32px; height:30px; border:0; border-radius:6px; background:transparent; color:#333; font-size:14px; }\n.editor-toolbar button:hover { background:#e8e8e8; }\n.editor-toolbar-divider { height:20px; width:1px; margin:0 4px; background:#ddd; }\n.compose-editor { min-height:300px; max-height:52vh; overflow:auto; padding:18px; border:1px solid #dedede; border-radius:0 0 9px 9px; background:#fff; color:#222; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.7; overflow-wrap:anywhere; }\n.compose-editor:focus-within { border-color:#aaa; box-shadow:0 0 0 3px rgba(0,113,227,.07); }\n.compose-body-content { min-height:120px; outline:0; }\n.compose-body-content p:first-child { margin-top:0; }\n.compose-body-content p:last-child { margin-bottom:0; }\n.compose-signature { max-width:100%; overflow-x:auto; }\n.compose-signature table { max-width:100%; }\n.compose-signature img { max-width:100%; height:auto; }\n.reply-all-wrap { margin-top:12px; }\n.compose-preview-note { margin:10px 0 0; color:#888; font-size:10px; line-height:1.5; }\n.compose-card-wide .compose-actions { align-items:center; }\n@media (max-width:680px) {\n  .compose-card-wide { width:100%; max-height:96vh; padding:15px; }\n  .compose-editor { min-height:240px; max-height:44vh; padding:13px; }\n  .compose-signature { overflow-x:auto; }\n  .compose-card-wide .compose-actions { align-items:stretch; }\n  .compose-card-wide .compose-actions .button { width:100%; }\n  .editor-toolbar button { width:29px; }\n}\n\n\n/* Full-page rich HTML composer */\nbody.composing { overflow:hidden; }\n.compose-page {\n  position:fixed; z-index:40; inset:0;\n  display:flex; flex-direction:column;\n  min-width:0; min-height:0;\n  background:#f7f8fa; color:#171717;\n}\n.compose-page-header {\n  min-height:72px; display:flex; align-items:center; justify-content:space-between;\n  gap:18px; padding:0 34px; border-bottom:1px solid #e8e8e8; background:#fff;\n}\n.compose-page-brand { display:flex; align-items:center; gap:11px; }\n.compose-page-brand > div:last-child { display:grid; gap:2px; }\n.compose-page-brand strong { font-size:14px; }\n.compose-page-brand span { color:#888; font-size:11px; }\n.compose-page-header-actions { display:flex; align-items:center; gap:16px; }\n.compose-page-label { color:#888; font-size:10px; font-weight:750; letter-spacing:.12em; }\n.compose-page-form { min-height:0; flex:1; display:flex; flex-direction:column; }\n.compose-page-scroll { min-height:0; flex:1; overflow-y:auto; padding:34px 28px 28px; }\n.compose-page-content { width:min(100%,1080px); margin:0 auto; }\n.compose-page-title-row { display:flex; align-items:flex-end; justify-content:space-between; gap:20px; margin-bottom:24px; }\n.compose-page-title-row h1 { margin:0; font-size:28px; font-weight:720; letter-spacing:-.045em; }\n.compose-page-title-row .muted { margin:0 0 4px; }\n.compose-envelope {\n  display:grid; grid-template-columns:minmax(220px,.85fr) minmax(300px,1.5fr);\n  gap:4px 20px; padding:22px 24px;\n  border:1px solid #e5e7eb; border-radius:12px; background:#fff;\n}\n.compose-page label { display:block; margin:12px 0 7px; color:#4c4c4c; font-size:12px; font-weight:650; }\n.compose-page input:not([type=\"checkbox\"]), .compose-page select {\n  width:100%; min-height:44px; padding:11px 13px;\n  border:1px solid #dedede; border-radius:8px; background:#fff; color:#111; outline:none;\n}\n.compose-page input:focus, .compose-page select:focus { border-color:#0071e3; box-shadow:0 0 0 3px rgba(0,113,227,.09); }\n#compose-from-wrap { grid-column:1; }\n#compose-to-wrap { grid-column:2; }\n#compose-subject-wrap { grid-column:1/-1; }\n.compose-page .compose-reply-summary { grid-column:1/-1; margin:8px 0 2px; }\n.compose-message-section { margin-top:22px; }\n.compose-page .editor-heading { margin:0 0 8px; }\n.compose-page .editor-toolbar { border:1px solid #dedede; border-bottom:0; background:#fafafa; }\n.compose-page .compose-editor {\n  min-height:280px; max-height:none; overflow:visible; padding:18px;\n  border:1px solid #dedede; border-radius:0 0 9px 9px; background:#fff; font-size:14px;\n}\n.compose-page .compose-body-content { min-height:220px; line-height:1.55; }\n.compose-body-content [data-renovah2o-signature=\"true\"] { max-width:100%; }\n.compose-body-content [data-renovah2o-signature=\"true\"] table { max-width:100%; }\n.compose-page .reply-all-wrap { margin-top:18px; }\n.compose-page .compose-preview-note { margin:16px 0 4px; font-size:11px; }\n.compose-page-footer {\n  min-height:76px; display:flex; align-items:center; justify-content:space-between;\n  gap:18px; padding:13px 34px; border-top:1px solid #e7e7e7; background:#fff;\n}\n.compose-page-footer-actions { display:flex; align-items:center; justify-content:flex-end; gap:10px; }\n.compose-page-footer .button { min-width:145px; }\n@media (max-width:760px) {\n  .compose-page-header { min-height:60px; padding:0 14px; }\n  .compose-page-label { display:none; }\n  .compose-page-header-actions { gap:8px; }\n  .compose-page-header-actions .button { min-height:36px; padding:0 12px; }\n  .compose-page-scroll { padding:22px 12px; }\n  .compose-page-title-row { display:block; margin-bottom:17px; }\n  .compose-page-title-row h1 { font-size:23px; }\n  .compose-page-title-row .muted { margin-top:7px; }\n  .compose-envelope { grid-template-columns:minmax(0,1fr); gap:2px; padding:15px; }\n  #compose-from-wrap, #compose-to-wrap, #compose-subject-wrap { grid-column:1; }\n  .compose-page .compose-editor { min-height:220px; padding:15px; }\n  .compose-page-footer { align-items:stretch; flex-direction:column; padding:12px 14px; gap:9px; }\n  .compose-page-footer-actions { display:grid; grid-template-columns:1fr; }\n  .compose-page-footer .button { width:100%; }\n  .compose-page-footer > .muted { text-align:center; }\n}\n\n\n/* CC and BCC recipient controls */\n.compose-recipient-toggle {\n  display:inline-flex; align-items:center; margin-top:9px; padding:0;\n  border:0; background:transparent; color:#0071e3; font-size:11px;\n  font-weight:650; cursor:pointer;\n}\n.compose-recipient-toggle:hover { text-decoration:underline; }\n.compose-extra-recipient-fields {\n  display:grid; grid-template-columns:repeat(2,minmax(0,1fr));\n  gap:10px; margin-top:8px;\n}\n.compose-extra-recipient-fields > div { min-width:0; }\n.compose-extra-recipient-fields input { font-size:12px; }\n@media (max-width:760px) {\n  .compose-extra-recipient-fields { grid-template-columns:minmax(0,1fr); gap:2px; }\n}\n\n\n/* Mobile inbox switcher: the R mark opens the account picker. */\n.mobile-inbox-trigger {\n  flex: 0 0 auto;\n  padding: 0;\n  border: 0;\n  cursor: pointer;\n}\n@media (min-width: 681px) {\n  .mobile-inbox-trigger { pointer-events: none; }\n}\n@media (max-width: 680px) {\n  .topbar { position: relative; z-index: 10; }\n  .mobile-inbox-menu {\n    position: absolute;\n    z-index: 30;\n    top: calc(100% + 7px);\n    left: 12px;\n    width: min(340px, calc(100vw - 24px));\n    padding: 15px 12px 10px;\n    border: 1px solid #e7e7e7;\n    border-radius: 12px;\n    background: #fff;\n    box-shadow: 0 14px 38px rgba(0,0,0,.16);\n  }\n  .mobile-inbox-menu .sidebar-label { padding: 0 9px; }\n  .mobile-inbox-menu .inbox-nav { display: grid; gap: 4px; margin: 9px 0 0; }\n  .mobile-inbox-menu .inbox-item { width: 100%; min-height: 53px; padding: 9px; }\n  .mobile-inbox-menu .inbox-copy strong { font-size: 12px; }\n  .mobile-inbox-menu .inbox-copy small { font-size: 10px; }\n  .mobile-inbox-menu {\n    max-height: min(72vh, 620px);\n    overflow-y: auto;\n    overscroll-behavior: contain;\n  }\n  .mobile-menu-divider {\n    height: 1px;\n    margin: 13px 7px 12px;\n    background: #e9e9e9;\n  }\n  .mobile-inbox-menu .mobile-folder-nav {\n    display: grid;\n    gap: 3px;\n    margin-top: 8px;\n    padding-bottom: 3px;\n  }\n  .mobile-inbox-menu .mobile-folder-button {\n    width: 100%;\n    min-height: 40px;\n    padding: 0 11px;\n    font-size: 12px;\n  }\n}\n\n\n/* Sandboxed email document: size is measured from its content. */\n.email-frame {\n  display: block;\n  width: 100%;\n  max-width: 100%;\n  min-width: 0;\n  min-height: 150px;\n  height: 150px;\n  border: 0;\n  background: #fff;\n  overflow: hidden;\n}\n\n\n\n/* Expanded desktop reader: keep the reading surface full-height. */\n@media (min-width: 681px) {\n  .app-shell.show-message-mobile {\n    height: 100vh;\n    min-height: 100vh;\n  }\n  .app-shell.show-message-mobile .workspace {\n    flex: 1 1 auto;\n    height: calc(100vh - 68px);\n    min-height: 0;\n    align-items: stretch;\n  }\n  .app-shell.show-message-mobile .message-pane {\n    height: 100% !important;\n    min-height: 100%;\n    overflow-y: auto;\n    align-self: stretch;\n    background: #fff;\n  }\n}\n","contentType":"text/css; charset=utf-8","cache":"no-cache"},"/favicon.svg":{"body":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\">\n  <rect width=\"64\" height=\"64\" rx=\"15\" fill=\"#111111\"/>\n  <path d=\"M18 47V17h15c9 0 14 4 14 12 0 6-3 10-9 11l10 7H35l-9-7v7H18zm8-14h7c4 0 6-1 6-4s-2-4-6-4h-7v8z\" fill=\"#ffffff\"/>\n</svg>\n","contentType":"image/svg+xml; charset=utf-8","cache":"public, max-age=86400"}};
const EMAIL_SIGNATURE_IMAGES = {"/email-signature-icons/email-icon-email.png":"iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAADD0lEQVR42u2YTU8TURSGnzNQNGkQN6Jiixt3imCsGn+CS+MfMCxQFhJaFhDlY0BNYGH9XPiRqH/BhYn/AAJFBTVq3AgtGGNcAKLB4hwX1TBMx6HQadE476pzpnfmfc977pl7LwQIECBAgP8Z4nk3MXMItZoRDqISLi81nQN5hiX3uL7n7foEtKRChHf1gnYBlZuc5CxCD8nokNtNw3VIjnz3X0AeIIQySGK6tTAHcmUzupq8vAc+l7eCdDdCnS2ygFHRwJW6Kfvf8jOsVnxVXOQ8yT2DIFpWAaZWMpe+CXL2V6Qaa7kLaPUuIZETtgvF0ipaxstfSrPjgvDJUfGn1p4DqjayKggm4Z2jJDKNZSOfyDQS3jmKSo+DXKgQARmXRzahOkZ7uo+WVKhkxFtSIeLpXlTHgKZCuLmUkLG0MgBd1Q1ybozTMXXYd/Jt0wcI7xoG+oGQKwc7N882ujL4NZByRBuwjBHi6UHMV1W+TNZEupMKGQd1JuYFyBuv4d4CDPlGTeQ4Qhew5OhencxtSxXlRtv0AeZmRlAGAXsyloEhauZjCF83LgDAlGWS0SF+aMw3N9bKulYc42q0C3P/97UeZRT80hv1L31xo5CsX6t7Wiit9fV3U3IvaZt+TIU8AGIublyhZr43L3umVjKf6UAZAK1yyfrp9RBfvwPFuOFz1jfugJsbicwTVB86+nYDljFMe/oyggLdLh+h54icJhmZKKaJGUW3wWRkgsWPR4E+IJv33XD2dciimCx+PFos+eIcsONuLAsMkMg8cnEjP+tXiyfunwNON2oiR1zmxu9aP+ZH1v134E9zAzV/rQFMv4mXToDdDThZ6oWrwT+OQEAgIBCQv4uxbdu0nnPvtmwePRXQWtv1QiEOjNh+7yC09VZJ98Fe5OPpC0DUFpxc+2CrY3Yv1o8XQLUt+gFktswCah3ks1jEuB6d9BaQO9Y4g+rtv6rYhX6SUbOwSZyM3AFtBu/9aJmQReQi2yKX3HV5IZ7elzva0yaQ7WUuoS/ABCL3S7WOChAgQIAA/z5+AlOnLfG8NYzsAAAAAElFTkSuQmCC","/email-signature-icons/email-icon-phone.png":"iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAF1UlEQVR42u2Za2wUVRTHf3d2WxaQtoAiKbtbigKCEAExRAkgKoSgSEiMCaCGyEMQgd1SkEjAgqiR1xQwoMgjhGhEhBi+KL6ihvBQCBKB8Agt7HZ5qDG8hD525/ihC70ztLhdoNMPnE+7587c+f/v3HPO/56Bu+auqVq94eiDwAQUfRDVvPY7xUKkFOErYoEv2KwSjYNAQVkIkYVARj3m+ZUMGcHC4Gl3CRRExyOsTmsm4SBXPH1YnXulIQl4r/8KleYgLHaM/wkqWjtgaYKiK2Akl6Ibza0Q8J47BJRnBJCljW3k33NjWd27qs67Q2WPo+R7oFmS1SsNTcCoWVGjm51afOZNwQMU+3eB2qR5OjHzrxbuEHBaFeUpzvGHLaYSVzq5Q8DAvteNzPwUg/eY7X9CuURA1Ak7sETn1PKYHHU4XCJA/JADyCMpzZDtPwlUajN2doeAGSwFzmtjfVKaoUjFgRLtTbr1BpSg2GMjUHQoM7U4UFocSHv3spCoX7R/zTif9USKcaDrJcs9Apb1nR2Yeu5/ZwjHhgEDtVU44B6BloF9wBkNzAsg6iaV+FmwNtuzGevcI1CkLBRbNU8e06L96gSvZAvQRCtj28kJbHK5Ehuf2f+qcSmBh11Ulb9IkWrQGFC1pRTCZYeBh5KOCqyqPJZ1OFcNPtYXZf1wA/h4+RBWdLzY0OcBo7aUgmKV5miC4Z1aM5x4yQF+j1vg6xZzXt96e1FTbzC5rHVSte50XN2M1pXluGS1E1h43yVguebJItOaDUBOu0+B3dpYdy5kLWhcBAAkbgL/aG9hMtNinSlSFgkZD1RoVxdSEHm+cREozj8Pop+uMjGsVSCK5cGDILNtyUDURsLR7o2jrXK9LhzK5ELWAS0jgVITWer/OJmttgF6tY6B1R8zrySlpxeebU5lZT4euUJ2MJIUhreRAEAo+iSKH7VrL5OgF8sDxwmV5qA8O0F10e6I4JWnWBQ8Ubf8OPUwGO8CQ7X2TSVQguIIcAzhGIZ1lKtNf2dlm8vpE6guXCtRMknz7Af6YgauUngyn7hnB4pcbfwsyDDM4N4b+07RoQhfAk1TXORyRDZAYlb1tk41Bmxp1TsDOK55egKrQRSL25fisQZVt2CuW1tQPxOKjr6hggtb6wEewIdSr6G8u5lWcn96bwCgINYTsXYCPu3ueSwNFFWDO9kF5fkW8DuesAavr4DKiv61yI/DIOtQqgWiOoPVKXkkvacOFF9jBoamRwCgIDIGUesd3imYgQ+TJAOItQ3o4bgmCrRJWX6Eo+1QqhMivYG3gBwtvz+mb01V77xVEP0AYaatLwFTr5MoPNscq+oThJE3mSV17RSODQNrm+Z5GzMwP30C1elzA/Cyo9U4l+LgO9oqjgVMoEXa4AGmHG+C13dVw3oVwxrMkrwdqQexU+xl+18FNjtOb/MJla1nyvHqbWIG1mJ5uiFKX72d9RZ+KzpWAN9onqZYxrz6ZaHaOhHZ/lHARge3MXh9Owif6gDAstwIxf7hWDIAkVHAM2mp1szKkUCZ9qDsW9hCzu0UWwQy3TFwESSEGVx/2zRDuGwvyKNJ2Psw/b3TfwP6djL9hQhOcZcFah3h6HZmRB5wR8zVx4oDa7Ckn63BVW2DiauDhKPv8+aJ7MZLAGBZ8DcyfD2AtcnUWlNJYRaVmSWEInOYdapl4yRw7SBkBsaBDEFwirlWKDWfCiNKKPIRodO97rycvhUrKvVxMSOMyCzsX350OwRswbC20SK4v86ORpF4uVAWS1ZzgJ8wAwPvLIFrNv30vViJmcCkm2gcgL9R7EDYgyX7UYmjxNpHyTvnIxFfCPK6tuyLWRqY0TAEaipzKxTjETWxHg3ga5+49E++cQxPd5bkHmlYAjXbweBS5GksNRrUcLtQS6n2zMEMLrjzMZCKTdibQbO2/VAyCBgA9HIoVvvBBuZiBhY1TBCnTSi3O0aiK0JHIB/EAuMAEv+c4vZnuGuNzP4DmKUDZGb2sf4AAAAASUVORK5CYII=","/email-signature-icons/email-icon-website.png":"iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAH00lEQVR42u2ZWWxU1xnHf9+dGXtMCIuoU5aZmgFsEpZACWqRIKBWilClNEhJCyKuCqgVlRJBwGBjXlqrD8jgZUzdSG3aJvAAKTStWicvkDZtoVUTKSGBOKTBBGN7AiQ0ZXGJl7lzTx88njnnztxZWBK1ynnyPfeb737/c/7favh8fbZLbpumTRfLCdjLgflAFYoK4L7k23cRulGcQdGJz3eMlqn/+uwB1HZPxvZVg1QDC4vQp0C9iXAAX+IgTZFLny6ArT0zwKoH1gElt3iIQ8B+fIlGmqd331kADd1Brvl3AnVA8DbTeRBFIxPs3TREBm8/gG0X7sVJHALuz/L2E5AOxImhZJumdzj5dyD57CBOM8r3JVCrgLIsuk4isprW0JnbB+Cp3pVY8gIw1vWmF2giENzP1XiCuxKdQER7vwWUH6RZY//7CPOxBwP4gusQaoGwS28/lvMYLRUv5zPNymt8TezbWNLhMn4ApX6IPVhFNPxT9pT3c5ez0zBeOEI09BOi4VbgFW1/JlBLe+V12sLtjLergB8BOm3uxrFeYkvsW7d2AyMn3+Fy1H8Cq4mG307t1PVOJS5nNUrcQNnzaIuc15y+U3v/H5z4LPbO+FA7qAUodQiYrX1rGMt5ONdNWDk5P0Ib3fi/UjK8xDAeIC47XHzekzIeIFpxDqRFez8WKakzdLSGTqLsJcBxbbcEx/otNbGq4gA0dAeTDjvWMB6+we6Z1wzZJ2OTgO9rl/ohvkBLhs5A6R4gnbxEbaS+Z6Ih0xa5Cqx0gbgbpQ6xqau0cAAjoVKLNupdSoZXEQ0PZMiWOOuBMZphUZon38iQ21Pej6g24xaGfOsz5KLhAZT9CKBHoYX4gzsKA7C1Z0YyzqcdFlmTcfLp9T0jnJY4z3inLOtnI/pSB7Mhq1xb5Coiq12OXc+2CxUF3IBVbyYptSuD8ynH++DLIPdpsr+hseKKJ4CnQx8j/E7bmc/m3nlZZVtDJxF2aztlOHZ9bgC13ZOB7xpx3h5q8jTIcR4xtakDBWSVg8aTn1WekuPsRiCm+deGpI0eAGxfNaA7SxPtlUM5gvBK7ekq/Zf/ktf8cdf/CPSnL01WepcukUEE/QBLsQNrc1BIqg0+B4L7PZVvvDAGWKzt/JlnFsfz11Nzh0HpQL9CQ7d3XRUf3Ofym8ezA9h0sTxZEo+C6WBPeb+n4rFqoVbjAHK8iBryuHGqV/wLPEXbK6+DelHbWZQM3S4AvsQKIzOLcyRPST/f9XyicPvlhMsT5+X5wVFDukQtz0IhNdf0B/l7HgCzTHn/6YIBOLZbtjK3vPU389NqXiYAocpoMi6GzuVWKnoFeYP2KZcLBtBWcckV48M55SdOfT9Zmo/eYFVmMbcldhxRy5LbQ0BnATcwftTVQE4V17+o+zUfugZytgDKjtZlx4mGl49E4TTn56bxqFLggSKsCYB6gJtf44v7fTYK/Y+u9A0o6zSilqZbQXn7DlNogfb9IikknZkALNWLYmn6UqctoUFsT31bYr9G1JoUgGhocRHGC1tjn6S+L7xEa+g73slP+bkW0yvcnkwKObxnNBLXP5iRuxlVfdrTGLZfuqdg++v6phgFo9LrnSzryoWZZmOl3ssEYLmijnKW5jnELjMPxOcUDCDuc8t25T4sZ5lrLNaZCSDuPzYyMUv5xMo8szXTR6SIKKKcRa6dPP5mFI0OIscyAbRPuQzqTc2gb7Kpa5x3dldvuZLLsiLGacuNpGkPnvSeuXaNAx7WfvsG0fC/s4dR4YDBa19wnafikfbyde1GvsbG1wP5h8BdpcAK7Zuv5SzZ/cEN5sBADnqX077EweSsclR5bc5SV3HUSEZl93w9f8ore8gYFijxLhq39pUBtcZtJYaf9wYwMiXeb9Qo1/x13s4lv3c9V+fnv1prbiT+kKNq3QlM08A+a8ySsg62tp+PkPCd1sLcIA5fZW/4lMcpvQPMSQ8ACOkcdc2avoCT6NN0nyIaXuDZbyvnH1qHOIDju5e9U3tzN/XN07tRNGo7QSwOs6V7gocz/8povEV+4F3BJp4w4r/Ic1nl6nsmopzDZnurdrmN966FJti7gbe0ndmIvyPJSXc+2Afc0CiylSc+GusRTTYbA9zA0HNZeT/o6wBmGc2Sx3DB8m6mZY3RfMODwJGMmxihyy+1nXKCQ9szo0npDmCSRt6fZ8ya6nsmouRouqwH4DrIGq9I5V2NtobOYDmPGbEeHkT8r1ITM3nrtxvNW6CW7ecj2qnOAqkxx+eBpgzOD1mvuYwfRuRRouGzNzdeb6l4GSXVLhCzUepVavoaUiG2KXIJodnIIQnfL0AJDcpK3pDGfbWb5skfpShTE/tx0mErjZCpWEtr6E83P15PRY+eh3CsFwB3Zo4hNBEf3Ic/GE92cTM0Q7fhiN81YTvLeHs+A04pwyXrk3F+mns6i5JHaQu9kj+pF7o291Xi47A5etHnp+pFRHpR1Gg3G09+w5+qYxynBcuaniwPsvyLSZ0AWZOLNjcHYLQM8JXWJRNM2W1urgZA7cIeyj0NvCUA6YRUQcLeich61yjyZtYQSp5FWY3Z4vydATC6njr3RaySx5PjvkVF9NgOwhsgB0kMP+8uDz49APp6MjaJgFoBai4iVSiJIM4crd8+B+oMyDsMyzGeDn3M5+v/YP0X3i6sQzi1FosAAAAASUVORK5CYII="};

const EMAIL_SIGNATURE_SVGS = {"/email-signature-icons/v2/email-social-instagram.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect x=\"0\" y=\"0\" width=\"48\" height=\"48\" rx=\"14\" fill=\"#e4f1ff\"/><path d=\"M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z\" transform=\"translate(12 12)\" fill=\"#0071e3\"/></svg>","/email-signature-icons/v2/email-social-youtube.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect x=\"0\" y=\"0\" width=\"48\" height=\"48\" rx=\"14\" fill=\"#e4f1ff\"/><path d=\"M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z\" transform=\"translate(12 12)\" fill=\"#0071e3\"/></svg>","/email-signature-icons/v2/email-social-tiktok.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect x=\"0\" y=\"0\" width=\"48\" height=\"48\" rx=\"14\" fill=\"#e4f1ff\"/><path d=\"M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.82.56-1.31 1.52-1.33 2.52-.01 1.01.44 2 1.25 2.58.91.68 2.14.82 3.21.43.98-.33 1.73-1.13 2.03-2.12.18-.58.21-1.2.2-1.81V.02z\" transform=\"translate(12 12)\" fill=\"#0071e3\"/></svg>","/email-signature-icons/v2/email-social-facebook.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect x=\"0\" y=\"0\" width=\"48\" height=\"48\" rx=\"14\" fill=\"#e4f1ff\"/><path d=\"M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z\" transform=\"translate(12 12)\" fill=\"#0071e3\"/></svg>","/email-signature-icons/v2/email-social-whatsapp.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect x=\"0\" y=\"0\" width=\"48\" height=\"48\" rx=\"14\" fill=\"#e4f1ff\"/><path d=\"M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.198-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.372-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.693.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.999-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.002-5.45 4.437-9.884 9.893-9.884 2.64.001 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.892 6.994c-.003 5.45-4.437 9.884-9.89 9.884M20.52 3.48A11.815 11.815 0 0 0 12.095 0C5.495 0 .13 5.365.127 11.967c-.001 2.116.552 4.182 1.604 6.006L0 24l6.188-1.623a11.9 11.9 0 0 0 5.903 1.503h.005c6.6 0 11.966-5.366 11.969-11.967a11.86 11.86 0 0 0-3.545-8.433z\" transform=\"translate(12 12)\" fill=\"#0071e3\"/></svg>"};

function staticAssetResponse(request) {
  const url = new URL(request.url);
  const signatureSvg = EMAIL_SIGNATURE_SVGS[url.pathname];
  if (signatureSvg) {
    return new Response(request.method === "HEAD" ? null : signatureSvg, {
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=604800" }
    });
  }
  const signatureImage = EMAIL_SIGNATURE_IMAGES[url.pathname];
  if (signatureImage) {
    const binary = atob(signatureImage);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Response(request.method === "HEAD" ? null : bytes, {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=604800"
      }
    });
  }
  const asset = INLINE_ASSETS[url.pathname];
  if (!asset) {
    return new Response("No encontrado.", { status: 404 });
  }
  return new Response(request.method === "HEAD" ? null : asset.body, {
    headers: {
      "Content-Type": asset.contentType,
      "Cache-Control": asset.cache
    }
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https:; font-src 'self' https: data:; img-src 'self' data: https:; connect-src 'self'; frame-src 'self' about:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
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

    return withSecurityHeaders(staticAssetResponse(request));
  },

  async email(message, env) {
    const rawRecipient = String(message.to || "").trim().toLowerCase();
    const resendTargets = {
      "info@renovah2o.com": env.RECEIVER_INFO,
      "julian@renovah2o.com": env.RECEIVER_JULIAN,
      "ordenes@renovah2o.com": env.RECEIVER_ORDENES
    };

    const matchedAddress = Object.keys(resendTargets).find((address) =>
      rawRecipient === address || rawRecipient.includes(address)
    ) || null;
    const mailboxKey = matchedAddress ? matchedAddress.split("@")[0] : "unknown";
    const resendTarget = matchedAddress ? resendTargets[matchedAddress] : env.RECEIVER_INFO;
    const gmailTarget = env.GMAIL_FORWARD;

    if (!gmailTarget || !resendTarget || gmailTarget === resendTarget) {
      const error = "Falta un destino válido de reenvío.";
      console.error("RenovaH2O email routing configuration error", {
        mailboxKey, envelopeTo: rawRecipient, gmailConfigured: Boolean(gmailTarget),
        resendConfigured: Boolean(resendTarget)
      });
      throw new Error(error);
    }

    const messageId = String(message.headers?.get("Message-ID") || "").trim();
    const messageDate = String(message.headers?.get("Date") || "").trim();
    let stateKey = null;
    let eventKey = crypto.randomUUID();

    // Cloudflare recommends scoping Message-ID deduplication to the envelope recipient.
    // Date and MAIL FROM reduce collisions when senders reuse Message-ID values.
    if (messageId) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        encoder.encode([
          rawRecipient,
          message.from || "",
          messageId.toLowerCase(),
          messageDate
        ].join("\n"))
      );
      const digestId = bytesToBase64Url(new Uint8Array(digest));
      stateKey = "email-routing-state:" + digestId;
      eventKey = digestId;
    }

    let state = {
      mailboxKey,
      envelopeTo: rawRecipient,
      messageId: messageId || null,
      gmail: { status: "pending", attempts: 0 },
      resend: { status: "pending", attempts: 0 }
    };

    if (stateKey) {
      try {
        const saved = await env.MAIL_SETTINGS.get(stateKey);
        if (saved) state = { ...state, ...JSON.parse(saved) };
      } catch (error) {
        console.error("No se pudo leer el estado idempotente del correo", {
          mailboxKey, error: String(error?.message || error)
        });
        // Do not forward either copy when we cannot tell whether Gmail was
        // already delivered during a previous SMTP attempt.
        throw new Error("No se pudo consultar el estado de entrega; se solicita reintento seguro.");
      }
    }
    state.receivedAt = state.receivedAt || new Date().toISOString();

    let statePersistenceReliable = true;
    const persistState = async () => {
      if (!stateKey) return true;
      try {
        await env.MAIL_SETTINGS.put(stateKey, JSON.stringify(state), {
          expirationTtl: 7 * 24 * 60 * 60
        });
        return true;
      } catch (error) {
        statePersistenceReliable = false;
        console.error("No se pudo guardar el estado idempotente del correo", {
          mailboxKey, error: String(error?.message || error)
        });
        return false;
      }
    };

    const errorText = (error) =>
      String(error?.message || error || "Error desconocido").slice(0, 1500);
    const isPermanentDestinationError = (error) =>
      /destination address not verified|recipient address not verified|invalid recipient/i.test(errorText(error));

    // Gmail is attempted only until one successful forward is recorded.
    // If the SMTP sender retries the same Message-ID, this prevents a duplicate Gmail copy.
    if (state.gmail?.status !== "fulfilled") {
      state.gmail = {
        status: "pending",
        attempts: Number(state.gmail?.attempts || 0) + 1
      };
      try {
        await message.forward(gmailTarget);
        state.gmail = {
          status: "fulfilled",
          attempts: state.gmail.attempts,
          deliveredAt: new Date().toISOString()
        };
      } catch (error) {
        state.gmail = {
          status: "rejected",
          attempts: state.gmail.attempts,
          error: errorText(error),
          failedAt: new Date().toISOString()
        };
      }
      await persistState();
    }

    const resendAttemptsThisRun = [];
    let resendError = null;

    // Resend gets one initial attempt and at most two retries. Gmail is never
    // included in this retry loop.
    if (state.resend?.status !== "fulfilled") {
      const retryDelays = [350, 900];
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        state.resend = {
          status: "pending",
          attempts: Number(state.resend?.attempts || 0) + 1
        };
        try {
          await message.forward(resendTarget);
          state.resend = {
            status: "fulfilled",
            attempts: state.resend.attempts,
            deliveredAt: new Date().toISOString()
          };
          resendAttemptsThisRun.push({
            attempt,
            status: "fulfilled",
            at: state.resend.deliveredAt
          });
          await persistState();
          resendError = null;
          break;
        } catch (error) {
          resendError = errorText(error);
          const failedAt = new Date().toISOString();
          resendAttemptsThisRun.push({
            attempt,
            status: "rejected",
            error: resendError,
            at: failedAt
          });
          state.resend = {
            status: "rejected",
            attempts: state.resend.attempts,
            error: resendError,
            failedAt
          };
          await persistState();

          if (isPermanentDestinationError(error) || attempt === 3) break;
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt - 1]));
        }
      }
    }

    const gmailDelivered = state.gmail?.status === "fulfilled";
    const resendDelivered = state.resend?.status === "fulfilled";

    const diagnostic = {
      receivedAt: state.receivedAt || new Date().toISOString(),
      failedAt: (!gmailDelivered || !resendDelivered) ? new Date().toISOString() : null,
      envelopeTo: rawRecipient,
      sender: String(message.from || ""),
      messageId: messageId || null,
      mailboxKey,
      resendTarget,
      gmail: state.gmail,
      resend: {
        ...state.resend,
        attemptsThisRun: resendAttemptsThisRun
      }
    };

    if (!gmailDelivered || !resendDelivered) {
      const failures = [];
      if (!gmailDelivered) {
        failures.push({ destination: "gmail", error: state.gmail?.error || "No se confirmó la entrega a Gmail." });
      }
      if (!resendDelivered) {
        failures.push({ destination: "resend", error: resendError || state.resend?.error || "No se confirmó la entrega a Resend." });
      }

      const historyEntry = {
        id: crypto.randomUUID(),
        failedAt: new Date().toISOString(),
        mailboxKey,
        envelopeTo: rawRecipient,
        sender: String(message.from || ""),
        messageId: messageId || null,
        gmail: state.gmail,
        resend: diagnostic.resend,
        failures
      };

      try {
        await Promise.all([
          env.MAIL_SETTINGS.put(
            "email-routing-debug:" + mailboxKey,
            JSON.stringify(diagnostic),
            { expirationTtl: 90 * 24 * 60 * 60 }
          ),
          env.MAIL_SETTINGS.put(
            "email-routing-history:" + mailboxKey + ":" +
              String(Date.now()).padStart(13, "0") + ":" + historyEntry.id,
            JSON.stringify(historyEntry),
            { expirationTtl: 90 * 24 * 60 * 60 }
          )
        ]);
      } catch (error) {
        console.error("No se pudo guardar el historial de fallos de correo", {
          mailboxKey, error: errorText(error)
        });
      }

      console.error("RenovaH2O email delivery incomplete", {
        mailboxKey,
        envelopeTo: rawRecipient,
        messageId: messageId || null,
        gmail: state.gmail?.status,
        resend: state.resend?.status,
        failures
      });

      // The alert uses the existing verified Resend sending domain. It contains
      // delivery metadata only; the original email body is never copied into the alert.
      try {
        await resendRequest(env, "/emails", {
          method: "POST",
          idempotencyKey: "routing-alert-" + historyEntry.id,
          body: {
            from: "RenovaH2O Alertas <info@renovah2o.com>",
            to: [gmailTarget],
            subject: "Aviso: copia de correo no entregada a RenovaH2O",
            text: [
              "El Worker de correo no pudo completar todas las copias del mensaje.",
              "",
              "Bandeja: " + mailboxKey,
              "Destino original: " + rawRecipient,
              "Remitente: " + String(message.from || "(no disponible)"),
              "Copia Gmail: " + (gmailDelivered ? "entregada" : "fallida"),
              "Copia Resend: " + (resendDelivered ? "entregada" : "fallida"),
              "Error Resend: " + (resendError || state.resend?.error || "ninguno"),
              "Intentos Resend en esta ejecución: " + resendAttemptsThisRun.length,
              "Fecha: " + historyEntry.failedAt,
              "",
              "Revisa el historial de diagnóstico de mail.renovah2o.com."
            ].join("\n")
          }
        });
      } catch (error) {
        console.error("No se pudo enviar el aviso de fallo de correo", {
          mailboxKey, error: errorText(error)
        });
      }

      // When Message-ID exists, propagate transient failures so the sender can retry;
      // the next invocation will skip any destination already confirmed as delivered.
      // Permanent Resend destination configuration errors are alerted and acknowledged,
      // because retrying them cannot repair the destination configuration.
      if (messageId && statePersistenceReliable && !gmailDelivered) {
        throw new Error("No se pudo entregar la copia de correo a Gmail: " + state.gmail?.error);
      }
      if (messageId && statePersistenceReliable && !resendDelivered && !isPermanentDestinationError(resendError)) {
        throw new Error("No se pudo entregar la copia a Resend tras tres intentos: " + resendError);
      }
      return;
    }

    try {
      await env.MAIL_SETTINGS.put(
        "email-routing-debug:" + mailboxKey,
        JSON.stringify(diagnostic),
        { expirationTtl: 90 * 24 * 60 * 60 }
      );
    } catch (error) {
      console.error("No se pudo guardar el diagnóstico de entrega", {
        mailboxKey, error: errorText(error)
      });
    }
  }
};
