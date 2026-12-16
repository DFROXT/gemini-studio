const DEFAULT_TUNNEL_URL = "https://placing-hurricane-chief-temporary.trycloudflare.com";
const qsBackend = new URLSearchParams(window.location.search).get("backend");
if (qsBackend !== null) localStorage.setItem("aa_api_base", qsBackend.trim().replace(/\/+$/, ""));
let apiBase = (
  localStorage.getItem("aa_api_base") ||
  (window.location.hostname.endsWith("github.io") ? DEFAULT_TUNNEL_URL : "")
).replace(/\/+$/, "");
function apiUrl(path) {
  return path.startsWith("http") ? path : `${apiBase}${path}`;
}

let token = localStorage.getItem("aa_token") || sessionStorage.getItem("aa_token") || "";
let conversations = [];
let activeConvId = null;
let showArchived = false;
let agentMode = false;
let webSearchMode = false;
let imageMode = false;
let pendingAttachments = [];
let activeAbort = null;
let userScrolledUp = false;

const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");
const convList = document.getElementById("convList");
const convSearchInput = document.getElementById("convSearchInput");
const activeConvTitle = document.getElementById("activeConvTitle");
const chatStream = document.getElementById("chatStream");
const emptyWelcome = document.getElementById("emptyWelcome");
const jumpBottomBtn = document.getElementById("jumpBottomBtn");

const promptInput = document.getElementById("promptInput");
const attachmentBar = document.getElementById("attachmentBar");
const agentToggleBtn = document.getElementById("agentToggleBtn");
const searchToggleBtn = document.getElementById("searchToggleBtn");
const imageToggleBtn = document.getElementById("imageToggleBtn");
const modeIndicator = document.getElementById("modeIndicator");
const sendBtn = document.getElementById("sendBtn");
const stopBtn = document.getElementById("stopBtn");
const streamStatus = document.getElementById("streamStatus");

const authModal = document.getElementById("authModal");
const authForm = document.getElementById("authForm");
const authErr = document.getElementById("authErr");
const infoModal = document.getElementById("infoModal");
const infoModalTitle = document.getElementById("infoModalTitle");
const infoModalBody = document.getElementById("infoModalBody");

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function api(path, opts = {}) {
  const res = await fetch(apiUrl(path), {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) {
    localStorage.removeItem("aa_token");
    sessionStorage.removeItem("aa_token");
    token = "";
    authErr.textContent = "Please sign in first (admin / password or access token).";
    authErr.classList.remove("hidden");
    authModal.classList.remove("hidden");
    throw new Error("Authentication required");
  }
  const ct = res.headers.get("Content-Type") || "";
  if (ct.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }
  return res;
}

function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function b64DecodeUtf8(b64) {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/* Resilient Markdown Renderer */
function renderMarkdown(raw) {
  const text = String(raw || "");
  const fences = (text.match(/```/g) || []).length;
  const normalized = fences % 2 === 1 ? `${text}\n\`\`\`` : text;
  const parts = normalized.split(/```(\w*)\n?([\s\S]*?)```/g);
  let html = "";
  for (let i = 0; i < parts.length; i += 3) {
    html += renderProse(parts[i] || "");
    if (i + 2 < parts.length) {
      const lang = (parts[i + 1] || "text").toLowerCase();
      const code = parts[i + 2] || "";
      const b64 = b64EncodeUtf8(code);
      const low = code.trim().slice(0, 200).toLowerCase();
      const isHtml = ["html", "htm", "html5", "svg"].includes(lang) || low.startsWith("<!doctype html") || low.startsWith("<html") || low.startsWith("<svg");
      const prevBtn = isHtml
        ? `<button class="code-btn" type="button" data-preview="${b64}" data-lang="${esc(lang)}">Preview</button>`
        : "";
      html += `
        <div class="code-card">
          <div class="code-top">
            <span>${esc(lang)}</span>
            <div class="code-btns">
              ${prevBtn}
              <button class="code-btn" type="button" data-copy="${b64}">Copy</button>
            </div>
          </div>
          <pre><code>${esc(code.trimEnd())}</code></pre>
        </div>
      `;
    }
  }
  return html;
}

function renderProse(txt) {
  if (!txt.trim()) return "";
  return txt
    .split(/\n{2,}/)
    .map((blk) => {
      let s = esc(blk.trim());
      // Tables
      if (s.includes("|") && /\n\|?[-:|\s]+\|/.test(s)) {
        const rows = s.split("\n").map((r) => r.trim()).filter(Boolean);
        if (rows.length >= 2) {
          const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          const hdr = cells(rows[0]).map((c) => `<th>${c}</th>`).join("");
          const body = rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
          return `<table><thead><tr>${hdr}</tr></thead><tbody>${body}</tbody></table>`;
        }
      }
      // Inline image markdown ![alt](url)
      s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, u) => {
        const src = u.startsWith("/api/") ? apiUrl(`${u}?token=${encodeURIComponent(token)}`) : u;
        return `<img src="${esc(src)}" alt="${esc(alt)}" />`;
      });
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a class="chip-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      s = s.replace(/^### (.+)$/gm, "<h3>$1</h3>");
      s = s.replace(/^## (.+)$/gm, "<h2>$1</h2>");
      s = s.replace(/^# (.+)$/gm, "<h1>$1</h1>");
      s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/`([^`]+)`/g, '<code class="inline">$1</code>');
      if (/^[-*] /m.test(s)) {
        const lis = s.split("\n").map((l) => (l.match(/^[-*] (.+)/) ? `<li>${l.replace(/^[-*] /, "")}</li>` : l)).join("");
        return `<ul>${lis}</ul>`;
      }
      if (s.startsWith("<h")) return s;
      return `<p>${s.replace(/\n/g, "<br/>")}</p>`;
    })
    .join("");
}

function smartScroll() {
  if (!userScrolledUp) chatStream.scrollTop = chatStream.scrollHeight;
}

chatStream.addEventListener("scroll", () => {
  const d = chatStream.scrollHeight - chatStream.scrollTop - chatStream.clientHeight;
  userScrolledUp = d > 80;
  jumpBottomBtn.classList.toggle("hidden", !userScrolledUp);
});

jumpBottomBtn.addEventListener("click", () => {
  userScrolledUp = false;
  chatStream.scrollTop = chatStream.scrollHeight;
  jumpBottomBtn.classList.add("hidden");
});

/* Mode & Composer Controls */
function syncModeUI() {
  agentToggleBtn.classList.toggle("active", agentMode);
  searchToggleBtn.classList.toggle("active", webSearchMode);
  imageToggleBtn.classList.toggle("active", imageMode);
  modeIndicator.classList.toggle("agent-on", agentMode);
  if (agentMode) modeIndicator.textContent = "Agent Mode Active";
  else if (imageMode) modeIndicator.textContent = "Image Generation";
  else if (webSearchMode) modeIndicator.textContent = "Web Search";
  else modeIndicator.textContent = "Standard Chat";
}

agentToggleBtn.addEventListener("click", () => {
  agentMode = !agentMode;
  syncModeUI();
});
searchToggleBtn.addEventListener("click", () => {
  webSearchMode = !webSearchMode;
  syncModeUI();
});
imageToggleBtn.addEventListener("click", () => {
  imageMode = !imageMode;
  syncModeUI();
});

/* Conversations */
async function loadConversations() {
  const q = convSearchInput.value.trim();
  const data = await api(`/api/conversations?q=${encodeURIComponent(q)}&archived=${showArchived ? "1" : "0"}`);
  conversations = data.conversations || [];
  renderConvList();
  if (!activeConvId && conversations.length) {
    await selectConversation(conversations[0].id);
  } else if (!conversations.length && !showArchived) {
    await createNewChat();
  }
}

const SVG = {
  spark: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>',
  zap: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  pin: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1V3H8v2a1 1 0 0 1 1 1z"/></svg>',
  edit: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  archive: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
  trash: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
  check: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  loader: '<svg class="spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
  x: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  circle: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/></svg>',
  chevron: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
  copy: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  regen: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  cont: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
  globe: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  ext: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  download: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  shield: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>',
  branch: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
};

function renderConvList() {
  convList.innerHTML = "";
  conversations.forEach((c) => {
    const el = document.createElement("div");
    el.className = `conv-item${c.id === activeConvId ? " active" : ""}`;
    el.innerHTML = `
      <span class="conv-name">${c.pinned ? `<span style="color:var(--accent);vertical-align:middle;margin-right:4px">${SVG.pin}</span>` : ""}${esc(c.title)}</span>
      <div class="conv-actions">
        <button class="conv-act" data-act="pin" title="${c.pinned ? "Unpin" : "Pin"}">${SVG.pin}</button>
        <button class="conv-act" data-act="rename" title="Rename">${SVG.edit}</button>
        <button class="conv-act" data-act="archive" title="${c.archived ? "Unarchive" : "Archive"}">${SVG.archive}</button>
        <button class="conv-act" data-act="del" title="Delete">${SVG.trash}</button>
      </div>
    `;
    el.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-act]");
      const act = btn?.dataset?.act;
      if (!act) {
        await selectConversation(c.id);
        closeMobileSidebar();
        return;
      }
      e.stopPropagation();
      if (act === "pin") {
        await api(`/api/conversations/${c.id}`, { method: "PATCH", body: JSON.stringify({ pinned: c.pinned ? 0 : 1 }) });
      } else if (act === "archive") {
        await api(`/api/conversations/${c.id}`, { method: "PATCH", body: JSON.stringify({ archived: c.archived ? 0 : 1 }) });
        if (activeConvId === c.id) activeConvId = null;
      } else if (act === "rename") {
        const next = window.prompt("Rename conversation:", c.title);
        if (next && next.trim()) {
          await api(`/api/conversations/${c.id}`, { method: "PATCH", body: JSON.stringify({ title: next.trim() }) });
        }
      } else if (act === "del") {
        await api(`/api/conversations/${c.id}`, { method: "DELETE" });
        if (activeConvId === c.id) activeConvId = null;
      }
      await loadConversations();
    });
    convList.appendChild(el);
  });
}

async function createNewChat() {
  const data = await api("/api/conversations", { method: "POST", body: JSON.stringify({ title: "New Conversation" }) });
  activeConvId = data.conversation.id;
  await loadConversations();
  await selectConversation(activeConvId);
}

async function selectConversation(cid) {
  activeConvId = cid;
  renderConvList();
  const data = await api(`/api/conversations/${cid}`);
  activeConvTitle.textContent = data.conversation.title;
  chatStream.innerHTML = "";
  const msgs = data.messages || [];
  if (!msgs.length) {
    chatStream.appendChild(emptyWelcome);
    emptyWelcome.classList.remove("hidden");
    return;
  }
  msgs.forEach((m) => renderSavedMessage(m));
  smartScroll();
}

function renderSavedMessage(m) {
  if (m.role === "user") {
    appendUserMsg(m);
    return;
  }
  const ui = createAssistantUI(false);
  if (m.meta?.task) {
    renderTaskSnapshot(ui, m.meta.task);
  }
  if (m.thought) {
    ui.thoughtBox.classList.remove("hidden");
    ui.thoughtContent.textContent = m.thought;
  }
  ui.mdBody.innerHTML = renderMarkdown(m.content);
  if (m.meta?.web_images?.length) renderWebImages(ui.webImagesRow, m.meta.web_images);
  if (m.meta?.sources?.length) renderSources(ui.sourcesRow, m.meta.sources);
  if (m.meta?.artifacts?.length) renderArtifacts(ui.artifactsRow, m.meta.artifacts);
  wireMsgActions(ui, m);
}

function appendUserMsg(m) {
  emptyWelcome.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "msg-wrap user";
  wrap.innerHTML = `
    <div class="bubble-user">${esc(m.content)}</div>
    <div class="msg-actions">
      <button class="msg-act" type="button" data-edit>${SVG.edit}<span>Edit</span></button>
    </div>
  `;
  wrap.querySelector("[data-edit]").addEventListener("click", async () => {
    const updated = window.prompt("Edit message:", m.content);
    if (!updated || !updated.trim() || !activeConvId) return;
    await api(`/api/conversations/${activeConvId}/messages/${m.id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: updated.trim(), truncate_after: true }),
    });
    await api("/api/chat/stream", { method: "OPTIONS" }).catch(() => {});
    await selectConversation(activeConvId);
    await sendMessage(updated.trim(), true, m.created_at);
  });
  chatStream.appendChild(wrap);
  smartScroll();
}

function createAssistantUI(showSkeleton = true) {
  emptyWelcome.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "msg-wrap";
  wrap.innerHTML = `
    <div class="bubble-assistant${showSkeleton ? " streaming" : ""}">
      <div class="assistant-head">
        <span class="ai-avatar">${SVG.spark}</span>
        <span>AUTO AGENT</span>
      </div>
      <div class="agent-panel hidden">
        <div class="agent-panel-head" data-agent-head>
          <span class="agent-summary" data-agent-summary>${SVG.zap} <span>Execution</span></span>
          <div class="agent-controls">
            <button class="ag-btn hidden" data-pause type="button">Pause</button>
            <button class="ag-btn hidden" data-resume type="button">Resume</button>
            <button class="ag-btn warn hidden" data-cancel type="button">Stop</button>
            <button class="ag-btn" data-toggle-agent type="button">Details</button>
          </div>
        </div>
        <div class="progress-track"><div class="progress-fill"></div></div>
        <div class="agent-body hidden">
          <div class="agent-steps"></div>
          <div class="agent-tools"></div>
          <div class="logs-box hidden"></div>
        </div>
      </div>
      <div class="thought-box hidden">
        <button class="thought-btn" type="button"><span class="thought-label" style="display:inline-flex;align-items:center;gap:6px">${SVG.spark} Reasoning</span>${SVG.chevron}</button>
        <div class="thought-content hidden"></div>
      </div>
      <div class="skeleton${showSkeleton ? "" : " hidden"}">
        <span class="kimi-dots"><i></i><i></i><i></i></span>
      </div>
      <div class="web-images-strip hidden"></div>
      <div class="md-body"></div>
      <div class="verify-card hidden"></div>
      <div class="artifacts-row hidden"></div>
      <div class="sources-wrap hidden"></div>
      <div class="msg-actions">
        <button class="msg-act" type="button" data-copy-msg>${SVG.copy}<span>Copy</span></button>
        <button class="msg-act" type="button" data-regen>${SVG.regen}<span>Regenerate</span></button>
        <button class="msg-act" type="button" data-cont>${SVG.cont}<span>Continue</span></button>
        <button class="msg-act" type="button" data-verify>${SVG.shield}<span>Verify</span></button>
        <button class="msg-act" type="button" data-fork>${SVG.branch}<span>Fork</span></button>
      </div>
    </div>
  `;
  const thoughtBtn = wrap.querySelector(".thought-btn");
  const thoughtContent = wrap.querySelector(".thought-content");
  thoughtBtn.addEventListener("click", () => thoughtContent.classList.toggle("hidden"));

  const agentPanel = wrap.querySelector(".agent-panel");
  const agentBody = wrap.querySelector(".agent-body");
  const toggleBtn = wrap.querySelector("[data-toggle-agent]");
  const toggleAgentBody = (forceOpen = null) => {
    const isHidden = forceOpen === true ? false : forceOpen === false ? true : agentBody.classList.toggle("hidden");
    if (forceOpen === true) agentBody.classList.remove("hidden");
    else if (forceOpen === false) agentBody.classList.add("hidden");
    toggleBtn.textContent = isHidden ? "Details" : "Hide";
  };
  wrap.querySelector("[data-agent-head]").addEventListener("click", (e) => {
    if (e.target.closest("[data-pause], [data-resume], [data-cancel]")) return;
    toggleAgentBody();
  });

  chatStream.appendChild(wrap);
  smartScroll();
  return {
    wrap,
    agentPanel,
    agentBody,
    agentSummary: wrap.querySelector("[data-agent-summary]"),
    toggleAgentBody,
    progressFill: wrap.querySelector(".progress-fill"),
    agentSteps: wrap.querySelector(".agent-steps"),
    agentTools: wrap.querySelector(".agent-tools"),
    logsBox: wrap.querySelector(".logs-box"),
    pauseBtn: wrap.querySelector("[data-pause]"),
    resumeBtn: wrap.querySelector("[data-resume]"),
    cancelBtn: wrap.querySelector("[data-cancel]"),
    bubble: wrap.querySelector(".bubble-assistant"),
    thoughtBox: wrap.querySelector(".thought-box"),
    thoughtLabel: wrap.querySelector(".thought-label"),
    thoughtContent,
    skeleton: wrap.querySelector(".skeleton"),
    webImagesRow: wrap.querySelector(".web-images-strip"),
    mdBody: wrap.querySelector(".md-body"),
    verifyCard: wrap.querySelector(".verify-card"),
    artifactsRow: wrap.querySelector(".artifacts-row"),
    sourcesRow: wrap.querySelector(".sources-wrap"),
    copyMsgBtn: wrap.querySelector("[data-copy-msg]"),
    regenBtn: wrap.querySelector("[data-regen]"),
    contBtn: wrap.querySelector("[data-cont]"),
    verifyBtn: wrap.querySelector("[data-verify]"),
    forkBtn: wrap.querySelector("[data-fork]"),
  };
}

function renderTaskSnapshot(ui, task) {
  ui.agentPanel.classList.remove("hidden");
  const nTools = (task.tools || []).length;
  const st = task.status === "completed" ? "Completed" : esc(task.status || "Done");
  ui.agentSummary.innerHTML = `${task.status === "failed" ? SVG.x : SVG.check} <span>${st}${nTools ? ` (${nTools} action${nTools > 1 ? "s" : ""})` : ""}</span>`;
  renderSteps(ui, task.steps || []);
  (task.tools || []).forEach((t) => {
    const box = document.createElement("div");
    box.className = "tool-box";
    box.innerHTML = `<div class="tool-head"><strong>${esc(t.tool_name)}</strong><span class="st-${t.status}">${esc(t.status)} (${t.duration_ms}ms)</span></div>`;
    ui.agentTools.appendChild(box);
  });
}

function renderSteps(ui, steps) {
  ui.agentSteps.innerHTML = "";
  let doneCount = 0;
  steps.forEach((s) => {
    if (s.status === "done") doneCount++;
    const icon = s.status === "done" ? SVG.check : s.status === "in_progress" ? SVG.loader : s.status === "error" ? SVG.x : SVG.circle;
    const row = document.createElement("div");
    row.className = "step-row";
    row.innerHTML = `
      <span class="step-left st-${s.status}">${icon}<span>${esc(s.title)}</span></span>
      <span class="st-${s.status}" style="font-size:0.74rem">${esc(s.detail || "")}</span>
    `;
    ui.agentSteps.appendChild(row);
  });
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;
  ui.progressFill.style.width = `${pct}%`;
}

function openLightbox(url, title, sourceUrl) {
  const modal = document.getElementById("lightboxModal");
  document.getElementById("lightboxImg").src = url;
  document.getElementById("lightboxCaption").textContent = title || "Web image";
  const srcLink = document.getElementById("lightboxSource");
  if (sourceUrl) {
    srcLink.href = sourceUrl;
    srcLink.classList.remove("hidden");
  } else {
    srcLink.classList.add("hidden");
  }
  modal.classList.remove("hidden");
}

function renderWebImages(row, images) {
  if (!row || !images || !images.length) return;
  row.classList.remove("hidden");
  row.innerHTML = "";
  const seen = new Set();
  images.forEach((im) => {
    const u = im.url || "";
    if (!u || seen.has(u)) return;
    seen.add(u);
    const dom = im.domain || (() => { try { return new URL(im.source_url || u).hostname.replace(/^www\./, ""); } catch { return "web"; } })();
    const favUrl = `https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(dom)}`;
    const card = document.createElement("div");
    card.className = "web-img-card";
    const img = document.createElement("img");
    img.src = u;
    img.alt = im.title || "Web result image";
    img.loading = "lazy";
    img.onerror = () => card.remove();
    const badge = document.createElement("div");
    badge.className = "web-img-dom";
    badge.innerHTML = `<img class="mini-fav" src="${esc(favUrl)}" alt="" onerror="this.style.display='none'" /><span>${esc(dom)}</span>`;
    card.appendChild(img);
    card.appendChild(badge);
    card.addEventListener("click", () => openLightbox(u, im.title, im.source_url));
    row.appendChild(card);
  });
}

function renderSources(row, sources) {
  if (!row || !sources || !sources.length) return;
  const deduped = [];
  const seen = new Set();
  sources.forEach((s) => {
    if (s.url && !seen.has(s.url)) {
      seen.add(s.url);
      deduped.push(s);
    }
  });
  if (!deduped.length) return;
  const wasOpen = Boolean(row.querySelector(".sources-grid:not(.hidden)"));
  row.classList.remove("hidden");

  const favSeen = new Set();
  const stackImgs = [];
  deduped.forEach((s) => {
    const dom = s.domain || (() => { try { return new URL(s.url).hostname.replace(/^www\./, ""); } catch { return "web"; } })();
    const fav = s.favicon || `https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(dom)}`;
    if (!favSeen.has(dom) && stackImgs.length < 4) {
      favSeen.add(dom);
      stackImgs.push(`<img src="${esc(fav)}" alt="${esc(dom)}" title="${esc(dom)}" onerror="this.style.display='none'" />`);
    }
  });

  row.innerHTML = `
    <button class="sources-pill${wasOpen ? " open" : ""}" type="button">
      <span class="fav-stack">${stackImgs.join("")}</span>
      <span>Sources (${deduped.length})</span>
      <span class="pill-chev">${SVG.chevron}</span>
    </button>
    <div class="sources-grid${wasOpen ? "" : " hidden"}"></div>
  `;
  const pill = row.querySelector(".sources-pill");
  const grid = row.querySelector(".sources-grid");
  pill.addEventListener("click", () => {
    const hiddenNow = grid.classList.toggle("hidden");
    pill.classList.toggle("open", !hiddenNow);
  });
  deduped.forEach((s) => {
    const dom = s.domain || (() => { try { return new URL(s.url).hostname.replace(/^www\./, ""); } catch { return "web"; } })();
    const fav = s.favicon || `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(dom)}`;
    const a = document.createElement("a");
    a.className = "source-card";
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.innerHTML = `
      <div class="source-top">
        <img class="source-fav" src="${esc(fav)}" alt="" onerror="this.style.display='none'" />
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(dom)}</span>
        ${SVG.ext}
      </div>
      <div class="source-title">${esc(s.title || dom)}</div>
      ${s.snippet ? `<div class="source-snip">${esc(s.snippet)}</div>` : ""}
    `;
    grid.appendChild(a);
  });
}

function renderArtifacts(row, artifacts) {
  row.classList.remove("hidden");
  row.innerHTML = "";
  artifacts.forEach((a) => {
    const link = document.createElement("a");
    link.className = "chip-link";
    link.href = apiUrl(`/api/files/${a.attachment_id}/download?token=${encodeURIComponent(token)}`);
    link.target = "_blank";
    link.innerHTML = `${SVG.download}<span>${esc(a.filename)}</span>`;
    row.appendChild(link);
  });
}

function wireMsgActions(ui, msgObj) {
  ui.copyMsgBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(msgObj.content || "");
    ui.copyMsgBtn.innerHTML = `${SVG.check}<span>Copied</span>`;
    setTimeout(() => (ui.copyMsgBtn.innerHTML = `${SVG.copy}<span>Copy</span>`), 1300);
  });
  ui.regenBtn.addEventListener("click", async () => {
    if (!activeConvId) return;
    const convData = await api(`/api/conversations/${activeConvId}`);
    const msgs = convData.messages || [];
    const idx = msgs.findIndex((x) => x.id === msgObj.id);
    if (idx > 0 && msgs[idx - 1].role === "user") {
      const prevUser = msgs[idx - 1];
      await sendMessage(prevUser.content, true, prevUser.created_at);
    }
  });
  ui.contBtn.addEventListener("click", () => sendMessage("Continue from where you stopped."));
  ui.verifyBtn.addEventListener("click", async () => {
    ui.verifyBtn.disabled = true;
    ui.verifyCard.classList.remove("hidden");
    ui.verifyCard.innerHTML = `<div class="verify-head">${SVG.loader}<span>Verifying claims against live web sources...</span></div>`;
    try {
      const convData = activeConvId ? await api(`/api/conversations/${activeConvId}`) : { messages: [] };
      const msgs = convData.messages || [];
      const idx = msgs.findIndex((x) => x.id === msgObj.id);
      const userPrompt = idx > 0 ? msgs[idx - 1].content : "";
      const res = await api("/api/chat/verify", {
        method: "POST",
        body: JSON.stringify({ prompt: userPrompt, answer: msgObj.content || "" }),
      });
      const cls = `ver-${(res.verdict || "Supported").split(" ")[0]}`;
      ui.verifyCard.innerHTML = `
        <div class="verify-head"><span class="${cls}">${SVG.shield} Reality-Check: ${esc(res.verdict)}</span></div>
        <div class="md-body">${renderMarkdown(res.summary || "")}</div>
      `;
      if (res.sources?.length) renderSources(ui.sourcesRow, res.sources);
    } catch (err) {
      ui.verifyCard.innerHTML = `<div class="verify-head ver-Needs">${SVG.x}<span>Verify failed: ${esc(err.message)}</span></div>`;
    } finally {
      ui.verifyBtn.disabled = false;
    }
  });
  ui.forkBtn.addEventListener("click", async () => {
    if (!activeConvId) return;
    const res = await api(`/api/conversations/${activeConvId}/fork`, {
      method: "POST",
      body: JSON.stringify({ up_to_created_at: msgObj.created_at }),
    });
    if (res.conversation?.id) {
      activeConvId = res.conversation.id;
      await loadConversations();
      await selectConversation(activeConvId);
    }
  });
}

/* File Attachments */
function renderAttachmentBar() {
  attachmentBar.innerHTML = "";
  attachmentBar.classList.toggle("hidden", !pendingAttachments.length);
  pendingAttachments.forEach((att) => {
    const chip = document.createElement("div");
    chip.className = "att-chip";
    chip.innerHTML = `<span>${esc(att.filename)}</span><button type="button">&times;</button>`;
    chip.querySelector("button").addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((x) => x.id !== att.id);
      renderAttachmentBar();
    });
    attachmentBar.appendChild(chip);
  });
}

async function uploadFiles(fileList) {
  if (!activeConvId) await createNewChat();
  for (const file of fileList) {
    streamStatus.classList.remove("hidden");
    streamStatus.textContent = `Uploading ${file.name}...`;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const data = await api("/api/files/upload", {
      method: "POST",
      body: JSON.stringify({
        conversation_id: activeConvId,
        filename: file.name,
        mime_type: file.type,
        content_base64: btoa(bin),
      }),
    });
    pendingAttachments.push(data.attachment);
    renderAttachmentBar();
  }
  streamStatus.classList.add("hidden");
}

/* Streaming Chat & Agent Execution */
async function sendMessage(promptText, isRegen = false, regenTs = null) {
  if (!promptText.trim() || activeAbort) return;
  if (!token) {
    authErr.textContent = "Please sign in first to use AUTO AGENT.";
    authErr.classList.remove("hidden");
    authModal.classList.remove("hidden");
    return;
  }
  if (!activeConvId) await createNewChat();
  if (isRegen && regenTs) {
    await selectConversation(activeConvId);
  }

  const atts = pendingAttachments.map((a) => a.id);
  pendingAttachments = [];
  renderAttachmentBar();

  activeAbort = new AbortController();
  sendBtn.classList.add("hidden");
  stopBtn.classList.remove("hidden");
  streamStatus.classList.remove("hidden");
  streamStatus.textContent = agentMode ? "Agent Planning..." : "Thinking...";

  let ui = null;
  let currentTaskId = null;
  let currentSteps = [];
  let textAcc = "";
  let thoughtAcc = "";
  let thoughtStart = null;
  let sourcesAcc = [];
  let webImagesAcc = [];
  let artifactsAcc = [];
  const toolCards = new Map();

  try {
    const res = await fetch(apiUrl("/api/chat/stream"), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      signal: activeAbort.signal,
      body: JSON.stringify({
        conversation_id: activeConvId,
        prompt: promptText,
        attachment_ids: atts,
        agent_mode: agentMode,
        web_search: webSearchMode,
        image_mode: imageMode,
        require_approval: Boolean(approveCheck && approveCheck.checked),
        regenerate_from_created_at: regenTs,
      }),
    });
    if (res.status === 401) {
      localStorage.removeItem("aa_token");
      sessionStorage.removeItem("aa_token");
      token = "";
      authErr.textContent = "Session expired or missing. Please sign in again.";
      authErr.classList.remove("hidden");
      authModal.classList.remove("hidden");
      throw new Error("Authentication required");
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(errBody || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() || "";

      for (const frame of frames) {
        let ev = "message";
        let ds = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) ds += line.slice(5).trim();
        }
        if (!ds) continue;
        const data = JSON.parse(ds);

        if (ev === "user_message") {
          appendUserMsg(data);
          ui = createAssistantUI(true);
        } else if (ev === "conversation_updated") {
          activeConvTitle.textContent = data.title;
          loadConversations();
        } else if (ev === "task_created") {
          currentTaskId = data.id;
          currentSteps = data.steps || [];
          ui.agentPanel.classList.remove("hidden");
          ui.agentSummary.innerHTML = `${SVG.loader} <span>Running agent workflow...</span>`;
          ui.pauseBtn.classList.remove("hidden");
          ui.cancelBtn.classList.remove("hidden");
          ui.logsBox.classList.remove("hidden");
          renderSteps(ui, currentSteps);

          ui.pauseBtn.onclick = async (e) => {
            e.stopPropagation();
            await api(`/api/tasks/${currentTaskId}/pause`, { method: "POST" });
            ui.pauseBtn.classList.add("hidden");
            ui.resumeBtn.classList.remove("hidden");
            streamStatus.textContent = "Paused";
          };
          ui.resumeBtn.onclick = async (e) => {
            e.stopPropagation();
            await api(`/api/tasks/${currentTaskId}/resume`, { method: "POST" });
            ui.resumeBtn.classList.add("hidden");
            ui.pauseBtn.classList.remove("hidden");
            streamStatus.textContent = "Resumed";
          };
          ui.cancelBtn.onclick = async (e) => {
            e.stopPropagation();
            await api(`/api/tasks/${currentTaskId}/cancel`, { method: "POST" });
            streamStatus.textContent = "Stopping...";
          };
        } else if (ev === "step_update") {
          const st = currentSteps.find((s) => s.step_index === data.step_index);
          if (st) {
            st.status = data.status;
            st.detail = data.detail || "";
            renderSteps(ui, currentSteps);
          }
        } else if (ev === "log") {
          ui.logsBox.textContent += `[${data.level}] ${data.message}\n`;
          ui.logsBox.scrollTop = ui.logsBox.scrollHeight;
        } else if (ev === "thought") {
          ui.skeleton.classList.add("hidden");
          ui.thoughtBox.classList.remove("hidden");
          if (!thoughtStart) thoughtStart = performance.now();
          const elapsed = ((performance.now() - thoughtStart) / 1000).toFixed(1);
          ui.thoughtLabel.innerHTML = `${SVG.spark} Thought for ${elapsed}s`;
          thoughtAcc += data.text || "";
          ui.thoughtContent.textContent = thoughtAcc;
        } else if (ev === "tool_call") {
          ui.skeleton.classList.add("hidden");
          ui.agentPanel.classList.remove("hidden");
          ui.agentSummary.innerHTML = `${SVG.loader} <span>Running ${esc(data.name)}...</span>`;
          streamStatus.textContent = `Running ${data.name}...`;
          if (data.status === "awaiting_approval") ui.toggleAgentBody(true);
          const box = document.createElement("div");
          box.className = "tool-box";
          box.innerHTML = `
            <div class="tool-head">
              <strong style="display:inline-flex;align-items:center;gap:6px">${SVG.zap} ${esc(data.name)}</strong>
              <span class="st-${data.status}">${esc(data.status)}</span>
            </div>
            <div class="tool-args hidden">${esc(JSON.stringify(data.args))}</div>
            <div class="approval-row${data.status === "awaiting_approval" ? "" : " hidden"}">
              <button class="btn-approve" type="button">Approve &amp; Run</button>
              <button class="btn-reject" type="button">Reject</button>
            </div>
          `;
          const argsEl = box.querySelector(".tool-args");
          box.querySelector(".tool-head").addEventListener("click", () => argsEl.classList.toggle("hidden"));
          const statusEl = box.querySelector(".tool-head span");
          const appRow = box.querySelector(".approval-row");
          box.querySelector(".btn-approve").onclick = async () => {
            appRow.classList.add("hidden");
            await api(`/api/tasks/${currentTaskId}/approve`, { method: "POST", body: JSON.stringify({ approval_id: data.id, approved: true }) });
          };
          box.querySelector(".btn-reject").onclick = async () => {
            appRow.classList.add("hidden");
            await api(`/api/tasks/${currentTaskId}/approve`, { method: "POST", body: JSON.stringify({ approval_id: data.id, approved: false }) });
          };
          ui.agentTools.appendChild(box);
          toolCards.set(data.id, { box, statusEl, appRow, name: data.name });
          smartScroll();
        } else if (ev === "tool_output") {
          ui.logsBox.textContent += data.chunk || "";
          ui.logsBox.scrollTop = ui.logsBox.scrollHeight;
        } else if (ev === "tool_status") {
          const tc = toolCards.get(data.id);
          if (tc) {
            tc.statusEl.className = `st-${data.status}`;
            tc.statusEl.textContent = data.status;
          }
        } else if (ev === "tool_result") {
          const tc = toolCards.get(data.id);
          if (tc) {
            tc.statusEl.className = `st-${data.status}`;
            tc.statusEl.textContent = data.status;
            tc.appRow.classList.add("hidden");
          }
          const n = toolCards.size;
          ui.agentSummary.innerHTML = `${data.status === "error" ? SVG.x : SVG.check} <span>${esc(data.name)} (${esc(data.status)}) · ${n} action${n > 1 ? "s" : ""}</span>`;
        } else if (ev === "task_status") {
          ui.pauseBtn.classList.add("hidden");
          ui.resumeBtn.classList.add("hidden");
          ui.cancelBtn.classList.add("hidden");
          const n = toolCards.size;
          ui.agentSummary.innerHTML = `${data.status === "failed" || data.status === "cancelled" ? SVG.x : SVG.check} <span>${data.status === "completed" ? "Completed" : esc(data.status)}${n ? ` · ${n} action${n > 1 ? "s" : ""}` : ""}</span>`;
        } else if (ev === "artifact") {
          artifactsAcc.push(data);
          renderArtifacts(ui.artifactsRow, artifactsAcc);
        } else if (ev === "grounding") {
          if (data.images?.length) {
            webImagesAcc = webImagesAcc.concat(data.images);
            renderWebImages(ui.webImagesRow, webImagesAcc);
          }
          if (data.sources?.length) {
            sourcesAcc = sourcesAcc.concat(data.sources);
            renderSources(ui.sourcesRow, sourcesAcc);
          }
        } else if (ev === "text") {
          ui.skeleton.classList.add("hidden");
          streamStatus.textContent = "Responding...";
          textAcc += data.text || "";
          ui.mdBody.innerHTML = `${renderMarkdown(textAcc)}<span class="stream-cursor"></span>`;
          smartScroll();
        } else if (ev === "error") {
          ui.skeleton.classList.add("hidden");
          ui.bubble.classList.remove("streaming");
          textAcc += `\n\n**Error:** ${data.message}`;
          ui.mdBody.innerHTML = renderMarkdown(textAcc);
        } else if (ev === "done" && data.message) {
          ui.bubble.classList.remove("streaming");
          ui.mdBody.innerHTML = renderMarkdown(textAcc || data.message.content || "");
          wireMsgActions(ui, data.message);
        }
      }
    }
  } catch (err) {
    if (ui) ui.bubble.classList.remove("streaming");
    if (err.name !== "AbortError" && ui) {
      ui.skeleton.classList.add("hidden");
      ui.mdBody.innerHTML = renderMarkdown(`${textAcc}\n\n**Error:** ${err.message}`);
    }
  } finally {
    if (ui) ui.bubble.classList.remove("streaming");
    activeAbort = null;
    sendBtn.classList.remove("hidden");
    stopBtn.classList.add("hidden");
    streamStatus.classList.add("hidden");
  }
}

/* Composer & UI Events */
sendBtn.addEventListener("click", () => {
  const val = promptInput.value.trim();
  if (!val) return;
  promptInput.value = "";
  promptInput.style.height = "auto";
  sendMessage(val);
});

promptInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendBtn.click();
  }
});

promptInput.addEventListener("input", () => {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 170)}px`;
});

stopBtn.addEventListener("click", () => {
  if (activeAbort) activeAbort.abort();
});

document.getElementById("attachBtn").addEventListener("click", () => document.getElementById("fileInput").click());
document.getElementById("fileInput").addEventListener("change", (e) => {
  if (e.target.files?.length) uploadFiles(e.target.files);
  e.target.value = "";
});

const dropZone = document.getElementById("composerBox");
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("drag-over");
  if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files);
});

/* Voice Input */
document.getElementById("voiceBtn").addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    alert("Speech recognition is not supported in this browser.");
    return;
  }
  const rec = new SR();
  rec.lang = "en-US";
  streamStatus.classList.remove("hidden");
  streamStatus.textContent = "Listening...";
  rec.onresult = (ev) => {
    promptInput.value = `${promptInput.value} ${ev.results[0][0].transcript}`.trim();
    streamStatus.classList.add("hidden");
  };
  rec.onerror = () => streamStatus.classList.add("hidden");
  rec.start();
});

/* Code Copy & Live HTML Preview inside chat */
chatStream.addEventListener("click", async (e) => {
  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) {
    await navigator.clipboard.writeText(b64DecodeUtf8(copyBtn.dataset.copy));
    copyBtn.textContent = "Copied";
    setTimeout(() => (copyBtn.textContent = "Copy"), 1300);
    return;
  }
  const prevBtn = e.target.closest("[data-preview]");
  if (prevBtn) {
    const codeCard = prevBtn.closest(".code-card");
    const nextEl = codeCard.nextElementSibling;
    if (nextEl && nextEl.classList.contains("preview-shell")) {
      nextEl.remove();
      prevBtn.textContent = "Preview";
      return;
    }
    let rawHtml = b64DecodeUtf8(prevBtn.dataset.preview);
    if (rawHtml.trim().toLowerCase().startsWith("<svg")) {
      rawHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d111a}</style></head><body>${rawHtml}</body></html>`;
    }
    const hook = '<script>(function(){const send=(lvl,a)=>parent.postMessage({aa_console:true,lvl,msg:[].map.call(a,x=>typeof x==="object"?JSON.stringify(x):String(x)).join(" ")},"*");const ol=console.log,oe=console.error;console.log=function(){send("log",arguments);ol.apply(console,arguments);};console.error=function(){send("err",arguments);oe.apply(console,arguments);};window.onerror=function(m){send("err",[m]);};})();</scr' + 'ipt>';
    const shell = document.createElement("div");
    shell.className = "preview-shell";
    shell.innerHTML = `
      <div class="preview-bar">
        <span>Interactive App Sandbox</span>
        <div class="code-btns">
          <button class="code-btn" type="button" data-vp="desktop">Desktop</button>
          <button class="code-btn" type="button" data-vp="mobile">Mobile</button>
          <button class="code-btn" type="button" data-open-tab>Open Tab</button>
        </div>
      </div>
      <div class="preview-frame-wrap"><iframe class="preview-iframe" sandbox="allow-scripts allow-modals"></iframe></div>
      <div class="preview-console hidden"></div>
    `;
    const iframe = shell.querySelector("iframe");
    iframe.srcdoc = /<head[^>]*>/i.test(rawHtml)
      ? rawHtml.replace(/<head[^>]*>/i, (m) => `${m}${hook}`)
      : `${hook}${rawHtml}`;
    const conEl = shell.querySelector(".preview-console");
    shell.querySelectorAll("[data-vp]").forEach((b) => {
      b.addEventListener("click", () => shell.classList.toggle("mobile", b.dataset.vp === "mobile"));
    });
    shell.querySelector("[data-open-tab]").addEventListener("click", () => {
      const blob = new Blob([rawHtml], { type: "text/html" });
      window.open(URL.createObjectURL(blob), "_blank", "noopener");
    });
    window.addEventListener("message", (ev) => {
      if (ev.source === iframe.contentWindow && ev.data?.aa_console) {
        conEl.classList.remove("hidden");
        conEl.textContent += `[${ev.data.lvl}] ${ev.data.msg}\n`;
      }
    });
    codeCard.after(shell);
    prevBtn.textContent = "Close Preview";
  }
});

/* More Tools Menu */
const moreToolsMenu = document.getElementById("moreToolsMenu");
document.getElementById("moreToolsBtn").addEventListener("click", () => moreToolsMenu.classList.toggle("hidden"));
document.addEventListener("click", (e) => {
  if (!e.target.closest(".more-menu-wrap")) moreToolsMenu.classList.add("hidden");
});

document.getElementById("continueBtn").addEventListener("click", () => {
  moreToolsMenu.classList.add("hidden");
  sendMessage("Continue from your previous response.");
});

document.getElementById("projectCtxBtn").addEventListener("click", async () => {
  moreToolsMenu.classList.add("hidden");
  if (!activeConvId) return;
  const data = await api(`/api/conversations/${activeConvId}`);
  const next = window.prompt("Project Context for this conversation:", data.conversation.project_context || "");
  if (next !== null) {
    await api(`/api/conversations/${activeConvId}`, { method: "PATCH", body: JSON.stringify({ project_context: next }) });
  }
});

document.getElementById("exportMdBtn").addEventListener("click", () => {
  if (activeConvId) window.open(apiUrl(`/api/conversations/${activeConvId}/export?format=md&token=${encodeURIComponent(token)}`), "_blank");
});
document.getElementById("exportJsonBtn").addEventListener("click", () => {
  moreToolsMenu.classList.add("hidden");
  if (activeConvId) window.open(apiUrl(`/api/conversations/${activeConvId}/export?format=json&token=${encodeURIComponent(token)}`), "_blank");
});

/* Hint chips */
document.querySelectorAll(".hint-chip").forEach((c) => {
  c.addEventListener("click", () => {
    agentMode = c.dataset.agent === "1";
    webSearchMode = c.dataset.search === "1";
    syncModeUI();
    sendMessage(c.dataset.prompt);
  });
});

/* Sidebar & Modals */
document.getElementById("newChatBtn").addEventListener("click", createNewChat);
convSearchInput.addEventListener("input", loadConversations);
document.getElementById("toggleArchivedBtn").addEventListener("click", (e) => {
  showArchived = !showArchived;
  e.target.classList.toggle("active", showArchived);
  loadConversations();
});

function closeMobileSidebar() {
  sidebar.classList.remove("open");
  sidebarBackdrop.classList.add("hidden");
}

document.getElementById("mobileMenuBtn").addEventListener("click", () => {
  if (window.innerWidth <= 820) {
    sidebar.classList.toggle("open");
    sidebarBackdrop.classList.toggle("hidden", !sidebar.classList.contains("open"));
  } else {
    sidebar.classList.toggle("collapsed");
  }
});
sidebarBackdrop.addEventListener("click", closeMobileSidebar);

document.querySelectorAll("[data-close-info]").forEach((el) => {
  el.addEventListener("click", () => infoModal.classList.add("hidden"));
});
document.querySelectorAll("[data-close-lightbox]").forEach((el) => {
  el.addEventListener("click", () => document.getElementById("lightboxModal").classList.add("hidden"));
});

document.getElementById("vpsHudBtn").addEventListener("click", async () => {
  infoModalTitle.textContent = "Live VPS Sandbox & Telemetry";
  infoModalBody.innerHTML = `<div class="kimi-dots"><i></i><i></i><i></i></div>`;
  infoModal.classList.remove("hidden");
  const d = await api(`/api/system/telemetry?conversation_id=${encodeURIComponent(activeConvId || "")}`);
  const upH = Math.floor((d.uptime_sec || 0) / 3600);
  const upM = Math.floor(((d.uptime_sec || 0) % 3600) / 60);
  document.getElementById("vpsHudLabel").textContent = `${d.hostname} · ${d.mem_used_mb}MB`;
  infoModalBody.innerHTML = `
    <div class="telemetry-grid">
      <div class="tele-card"><small>Host &amp; OS</small><strong>${esc(d.hostname)}</strong></div>
      <div class="tele-card"><small>CPU (${d.cpu_cores} cores)</small><strong>Load ${d.load_1m}</strong></div>
      <div class="tele-card"><small>Memory</small><strong>${d.mem_used_mb} / ${d.mem_total_mb} MB</strong></div>
      <div class="tele-card"><small>Disk Free</small><strong>${d.disk_free_gb} / ${d.disk_total_gb} GB</strong></div>
      <div class="tele-card"><small>Uptime</small><strong>${upH}h ${upM}m</strong></div>
      <div class="tele-card"><small>Sandbox Files</small><strong>${(d.sandbox_files || []).length} files</strong></div>
    </div>
    <form id="directCmdForm" class="row-actions">
      <input id="directCmdInput" style="flex:1" placeholder="Run instant VPS sandbox command (e.g. ls -la, python3 -V, free -h)..." required />
      <button class="btn-primary" style="flex:0 0 auto;padding:9px 16px" type="submit">Run</button>
    </form>
    <div id="directCmdOut" class="term-out">${(d.sandbox_files || []).map((f) => `${f.path} (${f.size}B)`).join("\n") || "Sandbox ready. Run any command above."}</div>
  `;
  document.getElementById("directCmdForm").onsubmit = async (ev) => {
    ev.preventDefault();
    const cmd = document.getElementById("directCmdInput").value.trim();
    const outEl = document.getElementById("directCmdOut");
    outEl.textContent = `$ ${cmd}\nRunning...`;
    const r = await api("/api/sandbox/exec", {
      method: "POST",
      body: JSON.stringify({ conversation_id: activeConvId, command: cmd }),
    });
    outEl.textContent = `$ ${cmd}\n${r.output || "(no output)"}\n[exit=${r.exit_code} in ${r.duration_sec}s]`;
  };
});

document.getElementById("openMemoryBtn").addEventListener("click", async () => {
  infoModalTitle.textContent = "Memory Manager";
  const data = await api(`/api/memories?conversation_id=${encodeURIComponent(activeConvId || "")}`);
  const list = data.memories || [];
  infoModalBody.innerHTML = `
    <form id="memAddForm" class="row-actions">
      <input id="memKey" placeholder="Key (e.g. coding_style)" required />
      <input id="memVal" placeholder="Preference or fact..." style="flex:2" required />
      <button class="btn-secondary" type="submit">Save</button>
    </form>
    <div id="memItems" class="stack">
      ${list.map((m) => `<div class="prov-row"><strong>${esc(m.key)}</strong><span>${esc(m.value)}</span><button class="btn-secondary" data-del-mem="${m.id}">Delete</button></div>`).join("") || "<p>No saved memories yet.</p>"}
    </div>
  `;
  infoModal.classList.remove("hidden");
  document.getElementById("memAddForm").onsubmit = async (e) => {
    e.preventDefault();
    await api("/api/memories", { method: "POST", body: JSON.stringify({ key: document.getElementById("memKey").value, value: document.getElementById("memVal").value }) });
    document.getElementById("openMemoryBtn").click();
  };
  infoModalBody.querySelectorAll("[data-del-mem]").forEach((b) => {
    b.onclick = async () => {
      await api(`/api/memories/${b.dataset.delMem}`, { method: "DELETE" });
      document.getElementById("openMemoryBtn").click();
    };
  });
});

document.getElementById("openProvidersBtn").addEventListener("click", async () => {
  infoModalTitle.textContent = "Server AI Providers & Routing";
  const data = await api("/api/providers");
  infoModalBody.innerHTML = data.providers
    .map(
      (p) => `
      <form class="prov-row" data-prov="${p.provider}">
        <div><strong>${esc(p.label)}</strong><div style="font-size:0.75rem;color:${p.configured ? "#34d399" : "#94a3b8"}">${p.configured ? "Configured" : "Not configured"} • ${esc(p.model)}</div></div>
        <input type="password" placeholder="New API key (optional)" />
        <button class="btn-secondary" type="submit">Save</button>
      </form>
    `
    )
    .join("");
  infoModal.classList.remove("hidden");
  infoModalBody.querySelectorAll("[data-prov]").forEach((f) => {
    f.onsubmit = async (e) => {
      e.preventDefault();
      const key = f.querySelector("input").value.trim();
      await api("/api/providers", { method: "POST", body: JSON.stringify({ provider: f.dataset.prov, api_key: key, enabled: true }) });
      document.getElementById("openProvidersBtn").click();
    };
  });
});

document.getElementById("openUsageBtn").addEventListener("click", async () => {
  infoModalTitle.textContent = "Token Usage & Audit Logs";
  const data = await api("/api/usage");
  const uRows = (data.usage || []).map((u) => `<div>${esc(u.provider)} / ${esc(u.model)}: ${u.requests} reqs (${u.prompt_tokens} in, ${u.completion_tokens} out)</div>`).join("") || "<div>No usage recorded yet.</div>";
  const aRows = (data.audit || []).slice(0, 12).map((a) => `<div style="font-size:0.78rem;color:#94a3b8">${esc(a.action)} — ${esc(a.detail_json)}</div>`).join("");
  infoModalBody.innerHTML = `<strong>Usage</strong>${uRows}<strong style="margin-top:10px">Recent Audit Logs</strong>${aRows}`;
  infoModal.classList.remove("hidden");
});

/* Auth */
const authBackendInput = document.getElementById("authBackendInput");
if (authBackendInput) authBackendInput.value = apiBase;

function applyBackendInput() {
  if (!authBackendInput) return;
  let val = authBackendInput.value.trim().replace(/\/+$/, "");
  if (val && !/^https?:\/\//i.test(val)) val = `https://${val}`;
  authBackendInput.value = val;
  apiBase = val;
  if (val) localStorage.setItem("aa_api_base", val);
  else localStorage.removeItem("aa_api_base");
}

document.getElementById("logoutBtn").addEventListener("click", () => {
  localStorage.removeItem("aa_token");
  sessionStorage.removeItem("aa_token");
  token = "";
  if (authBackendInput) authBackendInput.value = apiBase;
  authModal.classList.remove("hidden");
});

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authErr.classList.add("hidden");
  applyBackendInput();
  try {
    const res = await fetch(apiUrl("/api/auth/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: document.getElementById("authUserInput").value, password: document.getElementById("authPassInput").value }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || "Login failed");
    token = d.token;
    localStorage.setItem("aa_token", token);
    sessionStorage.setItem("aa_token", token);
    authModal.classList.add("hidden");
    await loadConversations();
  } catch (err) {
    authErr.textContent = err.message;
    authErr.classList.remove("hidden");
  }
});

document.getElementById("registerBtn").addEventListener("click", async () => {
  authErr.classList.add("hidden");
  applyBackendInput();
  try {
    const res = await fetch(apiUrl("/api/auth/register"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: document.getElementById("authUserInput").value, password: document.getElementById("authPassInput").value }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || "Registration failed");
    token = d.token;
    localStorage.setItem("aa_token", token);
    sessionStorage.setItem("aa_token", token);
    authModal.classList.add("hidden");
    await loadConversations();
  } catch (err) {
    authErr.textContent = err.message;
    authErr.classList.remove("hidden");
  }
});

const approveCheck = document.getElementById("approveCheck");
if (approveCheck) {
  approveCheck.checked = localStorage.getItem("aa_manual_approve") === "1";
  approveCheck.addEventListener("change", () => {
    localStorage.setItem("aa_manual_approve", approveCheck.checked ? "1" : "0");
  });
}

syncModeUI();
if (!token) {
  authModal.classList.remove("hidden");
} else {
  loadConversations().catch(() => authModal.classList.remove("hidden"));
}
