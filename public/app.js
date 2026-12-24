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
  signature: { enabled: true, html: "", text: "" }
};

const $ = (selector) => document.querySelector(selector);

const elements = {
  loginScreen: $("#login-screen"),
  appShell: $("#app-shell"),
  loginForm: $("#login-form"),
  loginPassword: $("#login-password"),
  loginError: $("#login-error"),
  inboxNav: $("#inbox-nav"),
  threadList: $("#thread-list"),
  listTitle: $("#list-title"),
  threadTotal: $("#thread-total"),
  messagePane: $("#message-pane"),
  searchInput: $("#search-input"),
  clearSearch: $("#clear-search"),
  composeModal: $("#compose-modal"),
  composeForm: $("#compose-form"),
  composeFrom: $("#compose-from"),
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
  elements.inboxNav.innerHTML = state.inboxes.map((inbox) => {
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

  elements.composeFrom.innerHTML = state.inboxes.map((inbox) =>
    `<option value="${escapeHtml(inbox.key)}">${escapeHtml(inbox.email)}</option>`
  ).join("");
  elements.composeFrom.value = state.activeInbox;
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
  state.folder = folder;
  state.selectedThreadId = null;
  state.selectedThread = null;

  document.querySelectorAll(".folder-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.folder === folder);
  });

  elements.listTitle.textContent = folderTitle(folder);
  renderEmptyMessage();
  refreshThreads();
}

function renderEmptyMessage() {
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
  $("#unread-count").textContent = unreadCount ? String(unreadCount) : "";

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
      <button class="thread-row ${unread ? "unread" : ""} ${selected ? "selected" : ""}" data-thread="${escapeHtml(id)}" type="button">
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
  const safeStyle = "<style>body{font-family:Arial,sans-serif;color:#222;line-height:1.55;font-size:14px;margin:18px;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}a{color:#1769d2}</style>";
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; font-src data:; form-action &#39;none&#39;; base-uri &#39;none&#39;">';
  return '<!doctype html><html><head><meta charset="utf-8">' + csp + safeStyle + '</head><body>' + html + '</body></html>';
}

function messageBody(message) {
  if (message.html) {
    return '<iframe class="email-frame" sandbox="" title="Contenido del correo" srcdoc="' +
      escapeHtml(emailDocument(message.html)).replace(/&#039;/g, "&#39;") + '"></iframe>';
  }
  return '<div class="plain-message">' + escapeHtml(message.text || "Este mensaje no contiene texto visible.") + '</div>';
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
      <button id="back-to-list" class="icon-button mobile-only" type="button" aria-label="Volver">←</button>
      <div class="message-actions">
        <button class="text-action" data-action="archive" type="button">Archivar</button>
        <button class="text-action" data-action="spam" type="button">Marcar spam</button>
        <button class="text-action danger-text" data-action="trash" type="button">Eliminar</button>
      </div>
    </div>
    <div class="conversation-heading">
      <div class="conversation-title-wrap">
        <h1>${escapeHtml(subject)}</h1>
        <span class="conversation-account">${escapeHtml(inbox?.email || "")}</span>
      </div>
      <span class="conversation-date">${escapeHtml(formatFullDate(thread.received_at || latest?.received_at))}</span>
    </div>
    <div class="messages">
      ${messages.map((message) => `
        <article class="email-message">
          <div class="email-message-header">
            <span class="sender-avatar message-avatar">${escapeHtml(initials(message.from))}</span>
            <div class="email-sender">
              <strong>${escapeHtml(senderName(message.from))}</strong>
              <span>${escapeHtml(message.from || "")}</span>
            </div>
            <time>${escapeHtml(formatFullDate(message.received_at))}</time>
          </div>
          <div class="email-recipients">
            <span>Para: ${escapeHtml(Array.isArray(message.to) ? message.to.join(", ") : (message.to || inbox?.email || ""))}</span>
          </div>
          <div class="email-body">${messageBody(message)}</div>
          ${message.attachments?.length ? `
            <div class="attachments">
              ${message.attachments.map((file) => `<span class="attachment-chip">▧ ${escapeHtml(file.filename || "Archivo adjunto")}</span>`).join("")}
            </div>
          ` : ""}
        </article>
      `).join("")}
    </div>
    <form id="reply-form" class="reply-composer">
      <div class="reply-heading">
        <strong>Responder</strong>
        <span>Desde ${escapeHtml(inbox?.email || "")}</span>
      </div>
      <textarea name="body" rows="5" placeholder="Escribe tu respuesta…" required></textarea>
      <div class="reply-footer">
        <label class="reply-all-label"><input type="checkbox" name="replyAll"> Responder a todos</label>
        <button class="button button-primary" type="submit" ${latest ? "" : "disabled"}>Enviar respuesta <span>↗</span></button>
      </div>
      <p class="form-error" id="reply-error" role="alert"></p>
    </form>
  `;

  $("#back-to-list")?.addEventListener("click", () => {
    elements.appShell.classList.remove("show-message-mobile");
  });

  $("#reply-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!latest) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    const text = String(body.get("body") || "").trim();
    const errorNode = $("#reply-error");
    const button = form.querySelector('button[type="submit"]');
    if (!text) return;
    button.disabled = true;
    button.textContent = "Enviando…";

    try {
      await api(
        "/api/inboxes/" + inbox.key + "/threads/" + thread.id + "/reply/" + latest.id,
        {
          method: "POST",
          body: JSON.stringify({
            text,
            replyAll: body.get("replyAll") === "on"
          })
        }
      );
      showToast("Respuesta enviada.");
      await openThread(thread.id);
      await refreshThreads();
    } catch (error) {
      errorNode.textContent = error.message;
      button.disabled = false;
      button.textContent = "Enviar respuesta ↗";
    }
  });

  elements.appShell.classList.add("show-message-mobile");
}

async function openThread(threadId) {
  const inbox = activeInbox();
  if (!inbox) return;
  state.selectedThreadId = threadId;
  renderThreads();
  elements.messagePane.innerHTML = '<div class="loading-state message-loading">Abriendo conversación…</div>';

  try {
    const detail = await api("/api/inboxes/" + inbox.key + "/threads/" + threadId);
    renderThread(detail);

    if (detail.thread?.read === false) {
      await api("/api/inboxes/" + inbox.key + "/threads/" + threadId, {
        method: "PATCH",
        body: JSON.stringify({ read: true })
      });
      await refreshThreads();
      const selected = elements.threadList.querySelector('[data-thread="' + CSS.escape(threadId) + '"]');
      selected?.classList.add("selected");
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
    elements.signatureModal.classList.add("hidden");
    showToast("Firma guardada. Se aplicará automáticamente al enviar.");
  } catch (error) {
    $("#signature-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Guardar firma";
  }
}

function openCompose() {
  state.activeDraftId = null;
  state.originalDraftText = "";
  elements.composeFrom.disabled = false;
  $("#compose-title").textContent = "Redactar correo";
  $("#compose-save").hidden = true;
  elements.composeFrom.value = state.activeInbox;
  $("#compose-to").value = "";
  $("#compose-subject").value = "";
  $("#compose-body").value = "";
  $("#compose-error").textContent = "";
  elements.composeModal.classList.remove("hidden");
  window.setTimeout(() => $("#compose-to").focus(), 50);
}

function closeCompose() {
  elements.composeModal.classList.add("hidden");
  elements.composeFrom.disabled = false;
}

function plainTextFromHtml(value) {
  const holder = document.createElement("div");
  holder.innerHTML = String(value || "");
  return holder.textContent || holder.innerText || "";
}

function draftHtmlFromText(value) {
  const body = escapeHtml(value).replace(/\n/g, "<br>");
  return '<div style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.7">' + body + '</div>';
}

async function openDraft(draftId) {
  const key = state.activeInbox;
  const result = await api("/api/inboxes/" + key + "/drafts/" + encodeURIComponent(draftId));
  const draft = result.data || result;
  state.activeDraftId = draft.id || draftId;
  state.originalDraftText = String(draft.text || plainTextFromHtml(draft.html) || "");
  elements.composeFrom.value = key;
  elements.composeFrom.disabled = true;
  $("#compose-title").textContent = "Borrador de correo";
  $("#compose-to").value = Array.isArray(draft.to) ? draft.to.join(", ") : (draft.to || "");
  $("#compose-subject").value = draft.subject || "";
  $("#compose-body").value = state.originalDraftText;
  $("#compose-error").textContent = "";
  $("#compose-save").hidden = false;
  elements.composeModal.classList.remove("hidden");
  window.setTimeout(() => $("#compose-to").focus(), 50);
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
  document.querySelectorAll(".folder-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.folder === "drafts");
  });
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
  const to = $("#compose-to").value.trim();
  const subject = $("#compose-subject").value.trim();
  const text = $("#compose-body").value.trim();
  if (!to || !subject || !text) throw new Error("Completa destinatario, asunto y mensaje.");
  const update = { to: to.split(",").map((value) => value.trim()).filter(Boolean), subject };
  if (text !== state.originalDraftText) {
    update.text = text;
    update.html = draftHtmlFromText(text);
  }
  await api("/api/inboxes/" + state.activeInbox + "/drafts/" + state.activeDraftId, {
    method: "PATCH",
    body: JSON.stringify(update)
  });
  state.originalDraftText = text;
  if (showMessage) showToast("Borrador guardado.");
  await refreshThreads();
}

async function submitCompose(event) {
  event.preventDefault();
  const form = new FormData(elements.composeForm);
  const key = state.activeInbox;
  const button = elements.composeForm.querySelector('button[type="submit"]');
  const payload = {
    to: String(form.get("to") || "").trim(),
    subject: String(form.get("subject") || "").trim(),
    text: String(form.get("body") || "").trim()
  };

  button.disabled = true;
  button.textContent = "Enviando…";
  $("#compose-error").textContent = "";

  try {
    if (state.activeDraftId) {
      await saveCurrentDraft(false);
      await api("/api/inboxes/" + key + "/drafts/" + state.activeDraftId + "/send", {
        method: "POST",
        body: "{}"
      });
      state.activeDraftId = null;
      closeCompose();
      state.folder = "sent";
      document.querySelectorAll(".folder-button").forEach((item) => {
        item.classList.toggle("active", item.dataset.folder === "sent");
      });
      elements.listTitle.textContent = folderTitle("sent");
      showToast("Correo enviado desde " + (activeInbox()?.email || key) + ".");
      await refreshThreads();
    } else {
      await api("/api/inboxes/" + key + "/send", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      closeCompose();
      showToast("Correo enviado.");
      await refreshThreads();
    }
  } catch (error) {
    $("#compose-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Enviar correo ↗";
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

elements.inboxNav.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-inbox]");
  if (!button) return;
  state.activeInbox = button.dataset.inbox;
  state.selectedThreadId = null;
  state.selectedThread = null;
  state.search = "";
  elements.searchInput.value = "";
  elements.clearSearch.classList.add("hidden");
  renderInboxNav();
  renderEmptyMessage();
  await refreshThreads();
  elements.appShell.classList.remove("show-message-mobile");
});

document.querySelectorAll(".folder-button").forEach((button) => {
  button.addEventListener("click", () => {
    elements.appShell.classList.remove("show-message-mobile");
    setFolder(button.dataset.folder);
  });
});

elements.threadList.addEventListener("click", (event) => {
  const draftButton = event.target.closest("[data-draft]");
  if (draftButton) {
    openDraft(draftButton.dataset.draft).catch((error) => showToast(error.message, true));
    return;
  }
  const button = event.target.closest("[data-thread]");
  if (button) openThread(button.dataset.thread);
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
$("#signature-settings-button").addEventListener("click", openSignatureSettings);
$("#signature-form").addEventListener("submit", saveSignatureSettings);
elements.signatureHtml.addEventListener("input", renderSignaturePreview);
elements.signatureEnabled.addEventListener("change", renderSignaturePreview);
document.querySelectorAll("[data-close-signature]").forEach((button) => {
  button.addEventListener("click", () => elements.signatureModal.classList.add("hidden"));
});
$("#compose-button").addEventListener("click", openCompose);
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
