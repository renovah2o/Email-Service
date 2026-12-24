const state = {
  inboxes: [],
  activeInbox: "info",
  folder: "inbox",
  threads: [],
  selectedThreadId: null,
  selectedThread: null,
  loading: false,
  search: "",
  searchTimer: null,
  activeDraftId: null,
  originalDraftText: "",
  signature: { enabled: true, html: "", text: "" },
  replyContext: null
};

const $ = (selector) => document.querySelector(selector);

const elements = {
  loginScreen: $("#login-screen"),
  appShell: $("#app-shell"),
  loginForm: $("#login-form"),
  loginPassword: $("#login-password"),
  loginError: $("#login-error"),
  inboxNav: $("#inbox-nav"),
  mobileInboxNav: $("#mobile-inbox-nav"),
  mobileFolderNav: $("#mobile-folder-nav"),
  mobileInboxMenu: $("#mobile-inbox-menu"),
  mobileInboxButton: $("#mobile-inbox-button"),
  threadList: $("#thread-list"),
  listTitle: $("#list-title"),
  threadTotal: $("#thread-total"),
  messagePane: $("#message-pane"),
  searchInput: $("#search-input"),
  clearSearch: $("#clear-search"),
  composePage: $("#compose-page"),
  composeSignatureWrap: $("#compose-signature-wrap"),
  composeSignaturePreview: $("#compose-signature-preview"),
  composeForm: $("#compose-form"),
  composeFrom: $("#compose-from"),
  composeBody: $("#compose-body"),
  composeTo: $("#compose-to"),
  composeCc: $("#compose-cc"),
  composeBcc: $("#compose-bcc"),
  composeRecipientFields: $("#compose-extra-recipient-fields"),
  composeRecipientToggle: $("#compose-recipient-toggle"),
  composeSubject: $("#compose-subject"),
  composeFromWrap: $("#compose-from-wrap"),
  composeToWrap: $("#compose-to-wrap"),
  composeSubjectWrap: $("#compose-subject-wrap"),
  composeReplySummary: $("#compose-reply-summary"),
  replyAllWrap: $("#reply-all-wrap"),
  signatureModal: $("#signature-modal"),
  signatureHtml: $("#signature-html"),
  signatureEnabled: $("#signature-enabled"),
  signaturePreview: $("#signature-preview"),
  toast: $("#toast"),
  connectionStatus: $("#connection-status")
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function parseRecipientInput(value) {
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => String(item || "").split(/[;,\n]+/))
    .map((item) => item.trim())
    .filter(Boolean);
}

function recipientInputValue(value) {
  return parseRecipientInput(value).join(", ");
}

function validRecipientInput(values) {
  return values.every((address) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
}

function setRecipientFieldsExpanded(expanded) {
  elements.composeRecipientFields.classList.toggle("hidden", !expanded);
  elements.composeRecipientToggle.setAttribute("aria-expanded", String(expanded));
  elements.composeRecipientToggle.textContent = expanded ? "Ocultar CC y BCC" : "Agregar CC y BCC";
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat("es-PA", sameDay
    ? { hour: "2-digit", minute: "2-digit" }
    : { day: "2-digit", month: "short" }
  ).format(date);
}

function formatFullDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-PA", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function senderName(value) {
  const raw = String(value || "Remitente desconocido");
  const match = raw.match(/^"?([^"<]+)"?\s*</);
  return (match ? match[1] : raw).trim();
}

function initials(value) {
  const name = senderName(value).replace(/<.*>/, "").trim();
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1
    ? words[0][0] + words[1][0]
    : (words[0] || "?").slice(0, 2)
  ).toUpperCase();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (response.status === 401) {
    showLogin("Tu sesión expiró. Inicia sesión otra vez.");
    throw new Error(data.error || "Sesión no válida.");
  }

  if (!response.ok) {
    throw new Error(data.error || "No se pudo completar la solicitud.");
  }

  return data;
}

function showLogin(message = "") {
  elements.appShell.classList.add("hidden");
  elements.loginScreen.classList.remove("hidden");
  elements.loginError.textContent = message;
  elements.loginPassword.value = "";
  window.clearInterval(window.mailRefreshTimer);
}

function showApp() {
  elements.loginScreen.classList.add("hidden");
  elements.appShell.classList.remove("hidden");
}

function showToast(message, isError = false) {
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", isError);
  elements.toast.classList.add("visible");
  window.clearTimeout(window.toastTimer);
  window.toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove("visible");
  }, 3000);
}

function setLoading(isLoading) {
  state.loading = isLoading;
  elements.connectionStatus.classList.toggle("busy", isLoading);
}

function activeInbox() {
  return state.inboxes.find((inbox) => inbox.key === state.activeInbox);
}

function renderInboxNav() {
  const inboxItems = state.inboxes.map((inbox) => {
    const active = inbox.key === state.activeInbox;
    const initialsText = inbox.email.split("@")[0].slice(0, 2).toUpperCase();
    return `
      <button class="inbox-item ${active ? "active" : ""}" data-inbox="${escapeHtml(inbox.key)}" type="button">
        <span class="inbox-avatar">${escapeHtml(initialsText)}</span>
        <span class="inbox-copy">
          <strong>${escapeHtml(inbox.name)}</strong>
          <small>${escapeHtml(inbox.email)}</small>
        </span>
        <span class="inbox-arrow">›</span>
      </button>
    `;
  }).join("");

  elements.inboxNav.innerHTML = inboxItems;
  if (elements.mobileInboxNav) elements.mobileInboxNav.innerHTML = inboxItems;

  elements.composeFrom.innerHTML = state.inboxes.map((inbox) =>
    `<option value="${escapeHtml(inbox.key)}">${escapeHtml(inbox.email)}</option>`
  ).join("");
  elements.composeFrom.value = state.activeInbox;
  renderMobileFolderNav();
}

function renderMobileFolderNav() {
  if (!elements.mobileFolderNav) return;
  const folders = [
    { key: "inbox", label: "Recibidos", icon: "▣" },
    { key: "drafts", label: "Borradores", icon: "✎" },
    { key: "sent", label: "Enviados", icon: "↗" },
    { key: "archive", label: "Archivados", icon: "▤" },
    { key: "spam", label: "Spam", icon: "!" },
    { key: "trash", label: "Papelera", icon: "⌫" }
  ];
  elements.mobileFolderNav.innerHTML = folders.map((folder) => {
    const active = state.folder === folder.key;
    return `
      <button class="folder-button mobile-folder-button ${active ? "active" : ""}" data-folder="${folder.key}" type="button" ${active ? 'aria-current="page"' : ""}>
        <span class="folder-icon">${folder.icon}</span>
        <span>${folder.label}</span>
        ${folder.key === "inbox" ? '<span id="mobile-unread-count" class="count"></span>' : ""}
      </button>
    `;
  }).join("");
}

function folderTitle(folder) {
  return {
    inbox: "Recibidos",
    drafts: "Borradores",
    sent: "Enviados",
    archive: "Archivados",
    spam: "Spam",
    trash: "Papelera"
  }[folder] || "Recibidos";
}

function setFolder(folder) {
  elements.appShell.classList.remove("show-message-mobile");
  state.folder = folder;
  state.selectedThreadId = null;
  state.selectedThread = null;

  document.querySelectorAll(".folder-button, .mobile-folder-button").forEach((button) => {
    const active = button.dataset.folder === folder;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });

  elements.listTitle.textContent = folderTitle(folder);
  renderEmptyMessage();
  refreshThreads();
}

function renderEmptyMessage() {
  stopEmailFrameFits();
  elements.messagePane.innerHTML = `
    <div class="empty-message">
      <div class="empty-icon">✉</div>
      <h2>Tu correo, en un solo lugar</h2>
      <p>Selecciona una conversación para leerla o redacta un mensaje nuevo.</p>
    </div>
  `;
}

function threadSender(thread) {
  return thread.from || thread.last_email?.from || thread.sender || thread.latest_email?.from || "Remitente desconocido";
}

function threadSubject(thread) {
  return thread.subject || thread.last_email?.subject || thread.latest_email?.subject || "(Sin asunto)";
}

function threadPreview(thread) {
  const source = thread.preview || thread.snippet || thread.last_email?.text || thread.latest_email?.text || "";
  return String(source).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function threadDate(thread) {
  return thread.received_at || thread.last_received_at || thread.updated_at || thread.last_email?.received_at || thread.latest_email?.received_at;
}

function renderThreads() {
  const inbox = activeInbox();
  const isDrafts = state.folder === "drafts";
  elements.threadTotal.textContent = state.threads.length
    ? state.threads.length + (isDrafts ? (state.threads.length === 1 ? " borrador" : " borradores") : (state.threads.length === 1 ? " mensaje" : " mensajes"))
    : "";
  const unreadCount = state.threads.filter((thread) => thread.read === false).length;
  const unreadText = unreadCount ? String(unreadCount) : "";
  $("#unread-count").textContent = unreadText;
  $("#mobile-unread-count")?.replaceChildren(document.createTextNode(unreadText));

  if (!state.threads.length) {
    elements.threadList.innerHTML = `
      <div class="list-empty">
        <span class="list-empty-icon">✉</span>
        <strong>${state.search ? "No encontramos resultados" : (isDrafts ? "No hay borradores" : "Todavía no hay mensajes")}</strong>
        <p>${state.search ? "Prueba con otro término de búsqueda." : (isDrafts ? "Los borradores que prepares aparecerán aquí." : "Los mensajes que lleguen a " + escapeHtml(inbox?.email || "tu cuenta") + " aparecerán aquí.")}</p>
      </div>
    `;
    return;
  }

  if (isDrafts) {
    elements.threadList.innerHTML = state.threads.map((draft) => {
      const id = draft.id || draft.draft_id;
      const recipients = Array.isArray(draft.to) ? draft.to.join(", ") : (draft.to || "Sin destinatario");
      const preview = draft.text || draft.subject || "Borrador sin contenido";
      return `
        <button class="thread-row" data-draft="${escapeHtml(id)}" type="button">
          <span class="sender-avatar">${escapeHtml(initials(recipients))}</span>
          <span class="thread-content">
            <span class="thread-topline">
              <strong>${escapeHtml(recipients)}</strong>
              <time>${escapeHtml(formatDate(draft.updated_at || draft.created_at))}</time>
            </span>
            <span class="thread-subject">${escapeHtml(draft.subject || "(Sin asunto)")}</span>
            <span class="thread-preview">${escapeHtml(preview).slice(0, 220)}</span>
          </span>
        </button>
      `;
    }).join("");
    return;
  }

  elements.threadList.innerHTML = state.threads.map((thread) => {
    const id = thread.id || thread.thread_id;
    const unread = thread.read === false;
    const selected = id === state.selectedThreadId;
    const sender = threadSender(thread);
    const subject = threadSubject(thread);
    const preview = threadPreview(thread);
    return `
      <button class="thread-row ${unread ? "unread" : ""} ${selected ? "selected" : ""}" data-thread="${escapeHtml(id)}" type="button" title="Un clic: vista previa · doble clic: ampliar">
        <span class="sender-avatar">${escapeHtml(initials(sender))}</span>
        <span class="thread-content">
          <span class="thread-topline">
            <strong>${escapeHtml(senderName(sender))}</strong>
            <time>${escapeHtml(formatDate(threadDate(thread)))}</time>
          </span>
          <span class="thread-subject">${escapeHtml(subject)}</span>
          <span class="thread-preview">${escapeHtml(preview || "Abrir conversación")}</span>
        </span>
        ${unread ? '<span class="unread-dot" aria-label="No leído"></span>' : ""}
      </button>
    `;
  }).join("");
}

async function refreshThreads() {
  const inbox = activeInbox();
  if (!inbox) return;

  setLoading(true);
  try {
    let result;
    if (state.folder === "drafts") {
      result = await api("/api/inboxes/" + inbox.key + "/drafts");
    } else {
      const query = new URLSearchParams({ folder: state.folder });
      if (state.search) query.set("q", state.search);
      const path = state.search
        ? "/api/inboxes/" + inbox.key + "/search?" + query.toString()
        : "/api/inboxes/" + inbox.key + "/threads?" + query.toString();
      result = await api(path);
    }
    state.threads = result.data || [];
    renderThreads();
    elements.connectionStatus.classList.remove("offline");
    elements.connectionStatus.innerHTML = "<i></i> Conectado";

    if (state.selectedThreadId && !state.threads.some((thread) =>
      (thread.id || thread.thread_id) === state.selectedThreadId
    )) {
      state.selectedThreadId = null;
      state.selectedThread = null;
      renderEmptyMessage();
    } else if (state.selectedThreadId) {
      const stillSelected = elements.threadList.querySelector('[data-thread="' + CSS.escape(state.selectedThreadId) + '"]');
      if (stillSelected) stillSelected.classList.add("selected");
    }
  } catch (error) {
    elements.threadList.innerHTML = '<div class="list-empty"><strong>No se pudo cargar el correo</strong><p>' + escapeHtml(error.message) + '</p></div>';
    elements.connectionStatus.classList.add("offline");
    elements.connectionStatus.innerHTML = "<i></i> Sin conexión";
  } finally {
    setLoading(false);
  }
}

function emailDocument(html) {
  const parsed = new DOMParser().parseFromString(String(html || ""), "text/html");

  // Email HTML is untrusted. Strip executable and interactive elements before
  // serializing it into the sandboxed srcdoc document.
  parsed.querySelectorAll([
    "script", "noscript", "form", "input", "button", "select", "option",
    "textarea", "iframe", "frame", "frameset", "object", "embed", "applet",
    "portal", "base", "meta[http-equiv='refresh']",
    "meta[http-equiv='content-security-policy']"
  ].join(",")).forEach((node) => node.remove());

  parsed.querySelectorAll("*").forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      if (
        name.startsWith("on") ||
        ["srcdoc", "action", "formaction", "ping", "autofocus"].includes(name)
      ) {
        node.removeAttribute(attribute.name);
      }
    });

    if (node.hasAttribute("style")) {
      node.setAttribute("style", sanitizeEmailCss(node.getAttribute("style")));
    }

    if (node.hasAttribute("href")) {
      const safeHref = safeEmailLink(node.getAttribute("href"));
      if (safeHref) {
        node.setAttribute("href", safeHref);
        if (node.tagName === "A") {
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noopener noreferrer");
        }
      } else {
        node.removeAttribute("href");
      }
    }

    if (node.hasAttribute("src")) {
      const safeSrc = safeEmailImageUrl(node.getAttribute("src"));
      if (safeSrc) node.setAttribute("src", safeSrc);
      else node.removeAttribute("src");
    }

    if (node.hasAttribute("srcset")) {
      // Keep the normal src as a fallback. The srcset parser's comma grammar
      // is ambiguous for data URIs, so do not copy untrusted candidates.
      node.removeAttribute("srcset");
    }

    if (node.tagName === "LINK") {
      const rel = String(node.getAttribute("rel") || "").toLowerCase().split(/\s+/);
      const href = safeEmailStylesheetUrl(node.getAttribute("href"));
      if (!rel.includes("stylesheet") || !href) node.remove();
      else node.setAttribute("href", href);
    }

    if (node.tagName === "STYLE") {
      node.textContent = sanitizeEmailCss(node.textContent || "");
    }
  });

  // These are deliberately low-specificity defaults. Mail-provided inline
  // styles, typography, table widths and line-height take precedence.
  const defaults = parsed.createElement("style");
  defaults.textContent = [
    // Keep email content inside the iframe without changing table display modes.
    ":where(*,*::before,*::after){box-sizing:border-box;}",
    ":where(html,body){min-height:0 !important;height:auto !important;max-width:100%;}",
    ":where(body){width:100%;margin:0;overflow-wrap:anywhere;word-wrap:break-word;}",
    ":where(a){max-width:100%;overflow-wrap:anywhere;word-break:break-word;}",
    ":where(img){max-width:100% !important;height:auto !important;}"
  ].join("");
  const csp = parsed.createElement("meta");
  csp.httpEquiv = "Content-Security-Policy";
  csp.content = "default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; style-src 'unsafe-inline' https:; font-src https: data:; img-src https: data:; media-src https: data:; upgrade-insecure-requests";
  const referrer = parsed.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";

  if (!parsed.head) {
    const head = parsed.createElement("head");
    parsed.documentElement.insertBefore(head, parsed.body || null);
  }
  parsed.head.append(csp, referrer, defaults);
  return "<!doctype html>\n" + parsed.documentElement.outerHTML;
}

function sanitizeEmailCss(value) {
  return String(value || "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/-moz-binding\s*:[^;]+;?/gi, "")
    .replace(/url\(\s*(['"]?)\s*(?:javascript:|vbscript:|data:text\/html)[^)]*\)/gi, "none")
    .replace(/http:\/\//gi, "https://");
}

function safeEmailImageUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || /^cid:/i.test(raw)) return "";
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(raw)) return raw;
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.protocol !== "https:") return "";
    return url.href;
  } catch {
    return "";
  }
}

function safeEmailStylesheetUrl(value) {
  const raw = String(value || "").trim();
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function safeEmailLink(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^(?:mailto:|tel:)/i.test(raw)) return raw;
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function messageBody(message) {
  if (message.html) {
    return '<iframe class="email-frame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" title="Contenido del correo" loading="lazy" referrerpolicy="no-referrer" srcdoc="' +
      escapeHtml(emailDocument(message.html)).replace(/&#039;/g, "&#39;") + '"></iframe>';
  }
  return '<div class="plain-message">' + escapeHtml(message.text || "Este mensaje no contiene texto visible.") + '</div>';
}

let emailFrameFitCleanups = [];

function stopEmailFrameFits() {
  emailFrameFitCleanups.forEach((cleanup) => cleanup());
  emailFrameFitCleanups = [];
}

function fitEmailFrames() {
  stopEmailFrameFits();
  elements.messagePane.querySelectorAll(".email-frame").forEach((frame) => {
    let measuredDoc = null;
    let scheduled = false;
    let lastObservedWidth = 0;

    const measure = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc || doc !== measuredDoc || !doc.body) return;

        const body = doc.body;
        const root = doc.documentElement;
        const visibleWidth = Math.floor(
          frame.clientWidth || frame.getBoundingClientRect().width || root.clientWidth || 0
        );
        if (!visibleWidth) return;

        // Reset before reading overflow so repeated passes never compound zoom.
        if (body.style.zoom !== "1") body.style.zoom = "1";

        const contentWidth = Math.ceil(Math.max(
          body.scrollWidth || 0,
          root.scrollWidth || 0
        ));
        const zoom = contentWidth > visibleWidth
          ? Math.min(1, visibleWidth / contentWidth)
          : 1;

        if (zoom < 1) body.style.zoom = String(zoom);

        // Use the rendered body bottom plus its scrollable content, both after zoom.
        const bodyRect = body.getBoundingClientRect();
        const renderedHeight = Math.max(
          bodyRect.bottom || 0,
          (body.scrollHeight || 0) * zoom,
          (body.offsetHeight || 0) * zoom
        );
        const height = Math.ceil(renderedHeight);
        const nextHeight = Math.min(Math.max(height, 150), 24000);
        const currentHeight = Math.round(frame.getBoundingClientRect().height || 0);
        if (Math.abs(nextHeight - currentHeight) > 2) {
          frame.style.height = nextHeight + "px";
        }
      } catch {
        // Keep the existing size if the browser does not expose the frame.
      }
    };

    const scheduleMeasure = () => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        measure();
      });
    };

    const attach = () => {
      const doc = frame.contentDocument;
      if (!doc || !doc.body || doc.URL !== "about:srcdoc" || doc === measuredDoc) return;
      measuredDoc = doc;

      try {
        doc.querySelectorAll("img").forEach((image) => {
          image.addEventListener("load", scheduleMeasure);
          image.addEventListener("error", scheduleMeasure);
        });
        doc.fonts?.ready?.then(scheduleMeasure).catch(() => {});

        // Observe the iframe's width only; ignore observer calls caused by height changes.
        if (typeof ResizeObserver !== "undefined") {
          lastObservedWidth = frame.getBoundingClientRect().width || 0;
          const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect?.width || frame.getBoundingClientRect().width || 0;
            if (Math.abs(width - lastObservedWidth) <= 1) return;
            lastObservedWidth = width;
            scheduleMeasure();
          });
          observer.observe(frame);
          emailFrameFitCleanups.push(() => observer.disconnect());
        }

        window.addEventListener("resize", scheduleMeasure, { passive: true });
        window.addEventListener("orientationchange", scheduleMeasure, { passive: true });
        emailFrameFitCleanups.push(() => {
          window.removeEventListener("resize", scheduleMeasure);
          window.removeEventListener("orientationchange", scheduleMeasure);
        });
        scheduleMeasure();
      } catch {
        // The sandbox remains isolated; measurement is best-effort only.
      }
    };

    frame.addEventListener("load", attach);
    if (frame.contentDocument?.readyState === "complete") attach();
  });
}
function emailSnippet(message) {
  const source = String(message.text || plainTextFromHtml(message.html || ""));
  const snippet = source.replace(/\\s+/g, " ").trim();
  return snippet ? snippet.slice(0, 180) : "Mensaje sin vista previa";
}

function renderThread(detail) {
  state.selectedThread = detail;
  const inbox = activeInbox();
  const thread = detail.thread || {};
  const messages = detail.emails || [];
  const subject = thread.subject || messages[messages.length - 1]?.subject || "(Sin asunto)";
  const latest = messages[messages.length - 1];

  elements.messagePane.innerHTML = `
    <div class="message-toolbar">
      <button id="back-to-list" class="icon-button message-window-back" type="button" aria-label="Volver a la bandeja" title="Volver a la bandeja">←</button>
      <div class="message-actions">
        <button id="open-reply-composer" class="text-action reply-action" type="button" ${latest ? '' : 'disabled'}>Responder <span aria-hidden="true">↗</span></button>
        <button class="text-action" data-action="archive" type="button">Archivar</button>
        <button class="text-action" data-action="spam" type="button">Marcar spam</button>
        <button class="text-action danger-text" data-action="trash" type="button">Eliminar</button>
      </div>
    </div>
    <div class="conversation-heading">
      <div class="conversation-title-wrap">
        <h1>${escapeHtml(subject)}</h1>
        <span class="conversation-account">Buzón: ${escapeHtml(inbox?.email || "")} · ${messages.length} ${messages.length === 1 ? "mensaje" : "mensajes"}</span>
      </div>
      <span class="conversation-date">${escapeHtml(formatFullDate(thread.received_at || latest?.received_at))}</span>
    </div>
    <div class="messages">
      ${messages.map((message, index) => `
        <details class="email-message" ${index === messages.length - 1 ? "open" : ""}>
          <summary class="email-message-header email-message-summary">
            <span class="sender-avatar message-avatar">${escapeHtml(initials(message.from))}</span>
            <div class="email-sender">
              <strong>${escapeHtml(senderName(message.from))}</strong>
              <span class="message-snippet">${escapeHtml(emailSnippet(message))}</span>
            </div>
            <time>${escapeHtml(formatFullDate(message.received_at))}</time>
          </summary>
          <div class="email-message-content">
            <div class="email-recipients">
              <span>Para: ${escapeHtml(Array.isArray(message.to) ? message.to.join(", ") : (message.to || inbox?.email || ""))}</span>
            </div>
            <div class="email-body">${messageBody(message)}</div>
            ${message.attachments?.length ? `
              <div class="attachments">
                ${message.attachments.map((file) => `<span class="attachment-chip">▧ ${escapeHtml(file.filename || "Archivo adjunto")}</span>`).join("")}
              </div>
            ` : ""}
          </div>
        </details>
      `).join("")}
    </div>
  `;

  $("#back-to-list")?.addEventListener("click", () => {
    elements.appShell.classList.remove("show-message-mobile");
  });

  $("#open-reply-composer")?.addEventListener("click", () => {
    if (latest) openReplyComposer(inbox, thread, latest);
  });

  fitEmailFrames();
  if (window.matchMedia("(max-width: 680px)").matches) {
    elements.appShell.classList.add("show-message-mobile");
  }
}

async function openThread(threadId) {
  const inbox = activeInbox();
  if (!inbox) return;
  state.selectedThreadId = threadId;
  elements.threadList.querySelectorAll("[data-thread]").forEach((row) => {
    row.classList.toggle("selected", row.dataset.thread === threadId);
  });
  elements.messagePane.innerHTML = '<div class="loading-state message-loading">Abriendo conversación…</div>';

  try {
    const detail = await api("/api/inboxes/" + inbox.key + "/threads/" + threadId);
    renderThread(detail);

    if (detail.thread?.read === false) {
      await api("/api/inboxes/" + inbox.key + "/threads/" + threadId, {
        method: "PATCH",
        body: JSON.stringify({ read: true })
      });
      const current = state.threads.find((item) => (item.id || item.thread_id) === threadId);
      if (current) current.read = true;
      const selected = elements.threadList.querySelector('[data-thread="' + CSS.escape(threadId) + '"]');
      selected?.classList.remove("unread");
      selected?.querySelector(".unread-dot")?.remove();
      const unreadCount = state.threads.filter((item) => item.read === false).length;
      const unreadText = unreadCount ? String(unreadCount) : "";
      $("#unread-count").textContent = unreadText;
      $("#mobile-unread-count")?.replaceChildren(document.createTextNode(unreadText));
    }
  } catch (error) {
    elements.messagePane.innerHTML = '<div class="list-empty"><strong>No se pudo abrir el mensaje</strong><p>' + escapeHtml(error.message) + '</p></div>';
  }
}

async function updateThread(action) {
  const inbox = activeInbox();
  const threadId = state.selectedThreadId;
  if (!inbox || !threadId) return;

  const changes = action === "read"
    ? { read: true }
    : action === "unread"
      ? { read: false }
      : { folder: action };

  try {
    await api("/api/inboxes/" + inbox.key + "/threads/" + threadId, {
      method: "PATCH",
      body: JSON.stringify(changes)
    });
    showToast(action === "trash" ? "Mensaje eliminado." : "Conversación actualizada.");
    state.selectedThreadId = null;
    state.selectedThread = null;
    elements.appShell.classList.remove("show-message-mobile");
    renderEmptyMessage();
    await refreshThreads();
  } catch (error) {
    showToast(error.message, true);
  }
}

function renderSignaturePreview() {
  const html = elements.signatureEnabled.checked
    ? elements.signatureHtml.value
    : '<p style="font:13px Arial;color:#777">La firma está desactivada.</p>';
  elements.signaturePreview.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https: data:; style-src \'unsafe-inline\';"><style>body{margin:12px;font-family:Arial,sans-serif;color:#222;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>' + html + '</body></html>';
}

async function openSignatureSettings() {
  try {
    const result = await api("/api/signature");
    const signature = result.data || result;
    state.signature = signature;
    elements.signatureEnabled.checked = signature.enabled !== false;
    elements.signatureHtml.value = signature.html || "";
    $("#signature-error").textContent = "";
    renderSignaturePreview();
    elements.signatureModal.classList.remove("hidden");
  } catch (error) {
    showToast("No se pudo abrir la configuración: " + error.message, true);
  }
}

async function saveSignatureSettings(event) {
  event.preventDefault();
  const button = $("#signature-form button[type='submit']");
  button.disabled = true;
  button.textContent = "Guardando…";
  $("#signature-error").textContent = "";
  try {
    const result = await api("/api/signature", {
      method: "POST",
      body: JSON.stringify({
        enabled: elements.signatureEnabled.checked,
        html: elements.signatureHtml.value
      })
    });
    state.signature = result.data || result;
    renderComposeSignaturePreview();
    elements.signatureModal.classList.add("hidden");
    showToast("Firma guardada. Se aplicará automáticamente al enviar.");
  } catch (error) {
    $("#signature-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Guardar firma";
  }
}

function stripSignatureFromHtml(value) {
  const holder = document.createElement("div");
  holder.innerHTML = String(value || "");
  holder.querySelectorAll('[data-renovah2o-signature="true"]').forEach((node) => node.remove());
  return holder.innerHTML.trim();
}

function plainTextFromHtml(value) {
  const holder = document.createElement("div");
  holder.innerHTML = String(value || "");
  holder.querySelectorAll("br").forEach((node) => node.replaceWith(document.createTextNode("\n")));
  holder.querySelectorAll("p,div,li,tr").forEach((node) => node.insertAdjacentText("beforeend", "\n"));
  return (holder.textContent || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function draftHtmlFromText(value) {
  const body = escapeHtml(value).replace(/\r?\n/g, "<br>");
  return body ? "<p>" + body + "</p>" : "<p><br></p>";
}

function renderComposeSignaturePreview() {
  const bodyNode = elements.composeBody.querySelector("[data-email-body]");
  if (!bodyNode) return;

  bodyNode.querySelectorAll('[data-renovah2o-signature="true"]').forEach((node) => node.remove());

  const html = state.signature?.enabled !== false ? String(state.signature?.html || "") : "";
  if (!html) return;

  const signature = document.createElement("div");
  signature.setAttribute("data-renovah2o-signature", "true");
  signature.setAttribute("contenteditable", "false");
  signature.setAttribute("style", "margin-top:24px;padding-top:16px");
  signature.innerHTML = html;
  bodyNode.appendChild(signature);
}

function setComposeEditor(bodyHtml = "") {
  const body = stripSignatureFromHtml(bodyHtml) || "<p><br></p>";
  elements.composeBody.innerHTML = '<div class="compose-body-content" data-email-body contenteditable="true" style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.55;min-height:220px;outline:none;overflow-wrap:anywhere">' + body + "</div>";
  renderComposeSignaturePreview();
}

function getComposeContent() {
  const bodyNode = elements.composeBody.querySelector("[data-email-body]");
  if (!bodyNode) return { text: "", html: "" };

  const contentNode = bodyNode.cloneNode(true);
  contentNode.querySelectorAll('[data-renovah2o-signature="true"]').forEach((node) => node.remove());
  const html = contentNode.innerHTML.trim();

  return {
    text: plainTextFromHtml(html),
    html: '<div data-renova-body="true" style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.55">' + html + "</div>"
  };
}

function openComposePage() {
  elements.composePage.classList.remove("hidden");
  document.body.classList.add("composing");
}

function configureComposeMode(mode) {
  const isReply = mode === "reply";
  elements.composeFromWrap.classList.toggle("hidden", isReply);
  elements.composeToWrap.classList.toggle("hidden", isReply);
  elements.composeSubjectWrap.classList.toggle("hidden", isReply);
  elements.composeReplySummary.classList.toggle("hidden", !isReply);
  elements.replyAllWrap.classList.toggle("hidden", !isReply);
  $("#compose-save").hidden = !state.activeDraftId;
  $("#compose-submit").innerHTML = isReply ? 'Enviar respuesta <span>↗</span>' : 'Enviar correo <span>↗</span>';
}

function openCompose() {
  state.activeDraftId = null;
  state.originalDraftText = "";
  state.replyContext = null;
  elements.composeFrom.disabled = false;
  $("#compose-title").textContent = "Nuevo correo";
  elements.composeFrom.value = state.activeInbox;
  elements.composeTo.value = "";
  elements.composeCc.value = "";
  elements.composeBcc.value = "";
  setRecipientFieldsExpanded(false);
  elements.composeSubject.value = "";
  $("#compose-error").textContent = "";
  $("#compose-reply-all").checked = false;
  configureComposeMode("new");
  setComposeEditor("");
  openComposePage();
  window.setTimeout(() => elements.composeTo.focus(), 50);
}

function openReplyComposer(inbox, thread, latest) {
  state.activeDraftId = null;
  state.replyContext = { inboxKey: inbox.key, threadId: thread.id, emailId: latest.id };
  elements.composeFrom.disabled = true;
  $("#compose-title").textContent = "Responder correo";
  elements.composeReplySummary.textContent = "Desde: " + inbox.email + "   ·   Para: " + String(latest.from || "").trim();
  elements.composeCc.value = "";
  elements.composeBcc.value = "";
  setRecipientFieldsExpanded(false);
  $("#compose-error").textContent = "";
  $("#compose-reply-all").checked = false;
  configureComposeMode("reply");
  setComposeEditor("");
  openComposePage();
  window.setTimeout(() => elements.composeBody.querySelector("[data-email-body]")?.focus(), 50);
}

function closeCompose() {
  elements.composePage.classList.add("hidden");
  document.body.classList.remove("composing");
  elements.composeFrom.disabled = false;
  state.replyContext = null;
}

async function openDraft(draftId) {
  const key = state.activeInbox;
  const result = await api("/api/inboxes/" + key + "/drafts/" + encodeURIComponent(draftId));
  const draft = result.data || result;
  state.activeDraftId = draft.id || draftId;
  state.replyContext = null;
  const bodyHtml = stripSignatureFromHtml(draft.html || draftHtmlFromText(draft.text || ""));
  state.originalDraftText = String(draft.text || plainTextFromHtml(bodyHtml) || "");
  elements.composeFrom.value = key;
  elements.composeFrom.disabled = true;
  $("#compose-title").textContent = "Borrador de correo";
  elements.composeTo.value = recipientInputValue(draft.to);
  elements.composeCc.value = recipientInputValue(draft.cc);
  elements.composeBcc.value = recipientInputValue(draft.bcc);
  setRecipientFieldsExpanded(Boolean(parseRecipientInput(draft.cc).length || parseRecipientInput(draft.bcc).length));
  elements.composeSubject.value = draft.subject || "";
  $("#compose-error").textContent = "";
  configureComposeMode("new");
  $("#compose-save").hidden = false;
  setComposeEditor(bodyHtml);
  openComposePage();
  window.setTimeout(() => elements.composeBody.querySelector("[data-email-body]")?.focus(), 50);
}

async function openDraftFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const draftId = params.get("draft");
  if (!draftId) return;
  const inboxKey = params.get("inbox") || "ordenes";
  if (!state.inboxes.some((inbox) => inbox.key === inboxKey)) {
    showToast("No encontramos la bandeja del borrador.", true);
    return;
  }
  state.activeInbox = inboxKey;
  state.folder = "drafts";
  state.search = "";
  elements.searchInput.value = "";
  elements.clearSearch.classList.add("hidden");
  renderInboxNav();
  document.querySelectorAll(".folder-button, .mobile-folder-button").forEach((button) => {
    const active = button.dataset.folder === "drafts";
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  renderMobileFolderNav();
  elements.listTitle.textContent = folderTitle("drafts");
  history.replaceState({}, "", window.location.pathname);
  await refreshThreads();
  try {
    await openDraft(draftId);
  } catch (error) {
    showToast("No se pudo abrir el borrador: " + error.message, true);
  }
}

async function saveCurrentDraft(showMessage = true) {
  if (!state.activeDraftId) return;
  const to = parseRecipientInput(elements.composeTo.value);
  const cc = parseRecipientInput(elements.composeCc.value);
  const bcc = parseRecipientInput(elements.composeBcc.value);
  const subject = elements.composeSubject.value.trim();
  const content = getComposeContent();
  if (!to.length || !subject || !content.text) throw new Error("Completa destinatario, asunto y mensaje.");
  if (!validRecipientInput([...to, ...cc, ...bcc])) throw new Error("Revisa las direcciones de Para, CC y BCC.");
  if (to.length + cc.length + bcc.length > 50) throw new Error("Puedes incluir hasta 50 destinatarios en total.");
  const update = {
    to,
    cc,
    bcc,
    subject,
    text: content.text,
    html: content.html
  };
  await api("/api/inboxes/" + state.activeInbox + "/drafts/" + state.activeDraftId, {
    method: "PATCH",
    body: JSON.stringify(update)
  });
  state.originalDraftText = content.text;
  if (showMessage) showToast("Borrador guardado.");
  await refreshThreads();
}

async function submitCompose(event) {
  event.preventDefault();
  const button = $("#compose-submit");
  const content = getComposeContent();
  const replyContext = state.replyContext;
  const key = replyContext ? replyContext.inboxKey : (state.activeDraftId ? state.activeInbox : elements.composeFrom.value);
  const to = parseRecipientInput(elements.composeTo.value);
  const cc = parseRecipientInput(elements.composeCc.value);
  const bcc = parseRecipientInput(elements.composeBcc.value);
  const subject = elements.composeSubject.value.trim();

  $("#compose-error").textContent = "";
  if (!content.text) {
    $("#compose-error").textContent = "Escribe el contenido del mensaje antes de enviarlo.";
    return;
  }
  if (!replyContext && (!to.length || !validRecipientInput(to))) {
    $("#compose-error").textContent = "Indica al menos una dirección válida en Para.";
    return;
  }
  if (!validRecipientInput([...cc, ...bcc])) {
    $("#compose-error").textContent = "Revisa las direcciones de CC y BCC.";
    return;
  }
  if (replyContext && cc.length + bcc.length >= 50) {
    $("#compose-error").textContent = "En una respuesta, CC y BCC deben sumar menos de 50 direcciones.";
    return;
  }
  if (!replyContext && to.length + cc.length + bcc.length > 50) {
    $("#compose-error").textContent = "Puedes incluir hasta 50 destinatarios en total.";
    return;
  }
  if (!replyContext && !subject) {
    $("#compose-error").textContent = "Escribe el asunto del correo.";
    return;
  }

  button.disabled = true;
  button.textContent = "Enviando…";
  try {
    if (replyContext) {
      await api("/api/inboxes/" + key + "/threads/" + replyContext.threadId + "/reply/" + replyContext.emailId, {
        method: "POST",
        body: JSON.stringify({
          text: content.text,
          html: content.html,
          ...(cc.length ? { cc } : {}),
          ...(bcc.length ? { bcc } : {}),
          replyAll: $("#compose-reply-all").checked
        })
      });
      const threadId = replyContext.threadId;
      closeCompose();
      showToast("Respuesta enviada.");
      await openThread(threadId);
      await refreshThreads();
    } else if (state.activeDraftId) {
      await saveCurrentDraft(false);
      await api("/api/inboxes/" + key + "/drafts/" + state.activeDraftId + "/send", { method: "POST", body: "{}" });
      state.activeDraftId = null;
      closeCompose();
      state.folder = "sent";
      document.querySelectorAll(".folder-button, .mobile-folder-button").forEach((item) => {
        const active = item.dataset.folder === "sent";
        item.classList.toggle("active", active);
        if (active) item.setAttribute("aria-current", "page");
        else item.removeAttribute("aria-current");
      });
      renderMobileFolderNav();
      elements.listTitle.textContent = folderTitle("sent");
      state.activeInbox = key;
      showToast("Correo enviado desde " + (activeInbox()?.email || key) + ".");
      await refreshThreads();
    } else {
      await api("/api/inboxes/" + key + "/send", {
        method: "POST",
        body: JSON.stringify({ to, cc, bcc, subject, text: content.text, html: content.html })
      });
      state.activeInbox = key;
      closeCompose();
      showToast("Correo enviado.");
      await refreshThreads();
    }
  } catch (error) {
    $("#compose-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.innerHTML = replyContext ? 'Enviar respuesta <span>↗</span>' : 'Enviar correo <span>↗</span>';
  }
}

async function initialize() {
  try {
    const session = await api("/api/session");
    if (!session.authenticated) {
      showLogin();
      return;
    }

    await startApp();
  } catch {
    showLogin();
  }
}

async function startApp() {
  showApp();
  const result = await api("/api/inboxes");
  state.inboxes = result.data || [];
  renderInboxNav();
  try {
    const signatureResult = await api("/api/signature");
    state.signature = signatureResult.data || state.signature;
  } catch (error) {
    console.error("No se pudo cargar la firma predeterminada:", error);
  }
  await refreshThreads();
  await openDraftFromLocation();

  window.clearInterval(window.mailRefreshTimer);
  window.mailRefreshTimer = window.setInterval(() => {
    if (!document.hidden && !elements.appShell.classList.contains("hidden")) {
      refreshThreads();
    }
  }, 60000);
}

elements.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = elements.loginForm.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Verificando…";
  elements.loginError.textContent = "";

  try {
    await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ password: elements.loginPassword.value })
    });
    await startApp();
  } catch (error) {
    elements.loginError.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Entrar";
  }
});

async function selectInbox(button) {
  if (!button) return;
  state.activeInbox = button.dataset.inbox;
  state.selectedThreadId = null;
  state.selectedThread = null;
  state.search = "";
  elements.searchInput.value = "";
  elements.clearSearch.classList.add("hidden");
  renderInboxNav();
  elements.mobileInboxMenu?.classList.add("hidden");
  elements.mobileInboxButton?.setAttribute("aria-expanded", "false");
  renderEmptyMessage();
  await refreshThreads();
  elements.appShell.classList.remove("show-message-mobile");
}

elements.inboxNav.addEventListener("click", (event) => {
  selectInbox(event.target.closest("[data-inbox]"));
});

elements.mobileInboxNav?.addEventListener("click", (event) => {
  selectInbox(event.target.closest("[data-inbox]"));
});

elements.mobileInboxButton?.addEventListener("click", () => {
  const isOpen = !elements.mobileInboxMenu.classList.contains("hidden");
  elements.mobileInboxMenu.classList.toggle("hidden", isOpen);
  elements.mobileInboxButton.setAttribute("aria-expanded", String(!isOpen));
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".brand") && !event.target.closest("#mobile-inbox-menu")) {
    elements.mobileInboxMenu?.classList.add("hidden");
    elements.mobileInboxButton?.setAttribute("aria-expanded", "false");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    elements.mobileInboxMenu?.classList.add("hidden");
    elements.mobileInboxButton?.setAttribute("aria-expanded", "false");
  }
});

document.querySelectorAll(".folder-button").forEach((button) => {
  button.addEventListener("click", () => {
    elements.appShell.classList.remove("show-message-mobile");
    setFolder(button.dataset.folder);
  });
});

elements.mobileFolderNav?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-folder]");
  if (!button) return;
  elements.appShell.classList.remove("show-message-mobile");
  elements.mobileInboxMenu.classList.add("hidden");
  elements.mobileInboxButton.setAttribute("aria-expanded", "false");
  setFolder(button.dataset.folder);
});

elements.threadList.addEventListener("click", (event) => {
  const draftButton = event.target.closest("[data-draft]");
  if (draftButton) {
    openDraft(draftButton.dataset.draft).catch((error) => showToast(error.message, true));
    return;
  }
  const button = event.target.closest("[data-thread]");
  if (button && event.detail < 2) {
    openThread(button.dataset.thread);
  }
});

elements.threadList.addEventListener("dblclick", (event) => {
  const button = event.target.closest("[data-thread]");
  if (!button) return;

  // The first click has already loaded the preview in the reading pane.
  // A double click simply expands that same pane in the current page.
  elements.appShell.classList.add("show-message-mobile");
});

elements.messagePane.addEventListener("click", (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action) updateThread(action);
});

elements.searchInput.addEventListener("input", () => {
  state.search = elements.searchInput.value.trim();
  elements.clearSearch.classList.toggle("hidden", !state.search);
  window.clearTimeout(state.searchTimer);
  state.searchTimer = window.setTimeout(refreshThreads, 350);
});

elements.clearSearch.addEventListener("click", () => {
  elements.searchInput.value = "";
  state.search = "";
  elements.clearSearch.classList.add("hidden");
  refreshThreads();
});

$("#refresh-button").addEventListener("click", refreshThreads);
function sanitizePastedHtml(value) {
  const template = document.createElement("template");
  template.innerHTML = String(value || "");
  const allowedTags = new Set(["A","B","STRONG","I","EM","U","S","P","DIV","SPAN","BR","HR","UL","OL","LI","BLOCKQUOTE","H1","H2","H3","H4","H5","H6","TABLE","THEAD","TBODY","TFOOT","TR","TD","TH","IMG"]);
  const allowedAttributes = new Set(["style","href","src","alt","title","width","height","colspan","rowspan","border","cellpadding","cellspacing","align","valign","bgcolor","class","dir"]);
  const clean = (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      if (node.nodeType === Node.COMMENT_NODE) node.remove();
      return;
    }
    if (["SCRIPT","STYLE","IFRAME","OBJECT","EMBED","SVG","MATH"].includes(node.tagName)) {
      node.remove();
      return;
    }
    if (!allowedTags.has(node.tagName)) {
      const parent = node.parentNode;
      if (!parent) return;
      while (node.firstChild) parent.insertBefore(node.firstChild, node);
      node.remove();
      return;
    }
    [...node.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith("on") || !allowedAttributes.has(name)) {
        node.removeAttribute(attribute.name);
      } else if ((name === "href" || name === "src") && !/^(https?:|mailto:|tel:|data:image\/(?:png|gif|jpe?g|webp);base64,)/i.test(value)) {
        node.removeAttribute(attribute.name);
      } else if (name === "style" && /(url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:)/i.test(value)) {
        node.removeAttribute(attribute.name);
      }
    });
    [...node.childNodes].forEach(clean);
  };
  [...template.content.childNodes].forEach(clean);
  return template.innerHTML;
}

$("#compose-body").addEventListener("paste", (event) => {
  event.preventDefault();
  const html = event.clipboardData?.getData("text/html") || "";
  if (html) {
    document.execCommand("insertHTML", false, sanitizePastedHtml(html));
    return;
  }
  const plainText = event.clipboardData?.getData("text/plain") || "";
  document.execCommand("insertText", false, plainText);
});

document.querySelectorAll("[data-editor-command]").forEach((button) => {
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    const command = button.dataset.editorCommand;
    if (command === "createLink") {
      const url = window.prompt("Dirección del enlace (URL):");
      if (url && /^https?:\/\//i.test(url)) document.execCommand(command, false, url);
      return;
    }
    document.execCommand(command, false);
    elements.composeBody.querySelector("[data-email-body]")?.focus();
  });
});
$("#signature-settings-button").addEventListener("click", openSignatureSettings);
$("#signature-form").addEventListener("submit", saveSignatureSettings);
elements.signatureHtml.addEventListener("input", renderSignaturePreview);
elements.signatureEnabled.addEventListener("change", renderSignaturePreview);
document.querySelectorAll("[data-close-signature]").forEach((button) => {
  button.addEventListener("click", () => elements.signatureModal.classList.add("hidden"));
});
$("#compose-button").addEventListener("click", openCompose);
elements.composeRecipientToggle.addEventListener("click", () => {
  const expanded = elements.composeRecipientToggle.getAttribute("aria-expanded") === "true";
  setRecipientFieldsExpanded(!expanded);
});
$("#compose-form").addEventListener("submit", submitCompose);
$("#compose-save").addEventListener("click", async () => {
  const button = $("#compose-save");
  button.disabled = true;
  try {
    await saveCurrentDraft(true);
  } catch (error) {
    $("#compose-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll("[data-close-compose]").forEach((button) => {
  button.addEventListener("click", closeCompose);
});

$("#logout-button").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST", body: "{}" });
  } catch {
    // The cookie is cleared on the server when the logout call succeeds.
  }
  showLogin();
});

initialize();
