const CHAT_MODEL = "gemini-3.5-flash-lite";
const IMAGE_MODEL = "gemini-2.5-flash-image";

let apiKey = sessionStorage.getItem("aa_web_api_key") || "";
let conversations = JSON.parse(localStorage.getItem("aa_web_convs_v1") || "[]");
let memories = JSON.parse(localStorage.getItem("aa_web_mems_v1") || "[]");
let usageStats = JSON.parse(localStorage.getItem("aa_web_usage_v1") || '{"requests":0,"promptTokens":0,"completionTokens":0}');
let vfs = JSON.parse(localStorage.getItem("aa_web_vfs_v1") || "{}");

let activeConvId = null;
let showArchived = false;
let agentMode = false;
let webSearchMode = false;
let imageMode = false;
let pendingAttachments = [];
let activeAbort = null;
let paused = false;
let cancelled = false;
let userScrolledUp = false;
const approvalWaiters = new Map();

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

const AGENT_TOOLS = [
  {
    name: "run_js",
    description: "Execute JavaScript in an isolated browser Web Worker sandbox for math, data parsing, and logic.",
    parameters: {
      type: "OBJECT",
      properties: { code: { type: "STRING", description: "JavaScript statements returning a result." } },
      required: ["code"],
    },
  },
  {
    name: "analyze_csv",
    description: "Analyze an attached CSV file by attachment id and compute row count and numeric stats.",
    parameters: {
      type: "OBJECT",
      properties: { attachment_id: { type: "STRING", description: "Attachment id" } },
      required: ["attachment_id"],
    },
  },
  {
    name: "generate_chart_svg",
    description: "Create an SVG bar chart from category labels and numeric values.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        labels: { type: "ARRAY", items: { type: "STRING" } },
        values: { type: "ARRAY", items: { type: "NUMBER" } },
      },
      required: ["title", "labels", "values"],
    },
  },
  {
    name: "write_sandbox_file",
    description: "Create or update a file inside the browser virtual workspace (e.g. index.html, styles.css, app.js).",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, content: { type: "STRING" } },
      required: ["path", "content"],
    },
  },
  {
    name: "read_sandbox_file",
    description: "Read a file inside the browser virtual workspace.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" } },
      required: ["path"],
    },
  },
  {
    name: "list_sandbox_files",
    description: "List all files in the browser virtual workspace.",
    parameters: { type: "OBJECT", properties: {} },
  },
  {
    name: "save_memory",
    description: "Save a user preference or project fact to persistent memory.",
    parameters: {
      type: "OBJECT",
      properties: { key: { type: "STRING" }, value: { type: "STRING" } },
      required: ["key", "value"],
    },
  },
];

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function saveAll() {
  localStorage.setItem("aa_web_convs_v1", JSON.stringify(conversations));
  localStorage.setItem("aa_web_mems_v1", JSON.stringify(memories));
  localStorage.setItem("aa_web_usage_v1", JSON.stringify(usageStats));
  localStorage.setItem("aa_web_vfs_v1", JSON.stringify(vfs));
}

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

agentToggleBtn.addEventListener("click", () => { agentMode = !agentMode; syncModeUI(); });
searchToggleBtn.addEventListener("click", () => { webSearchMode = !webSearchMode; syncModeUI(); });
imageToggleBtn.addEventListener("click", () => { imageMode = !imageMode; syncModeUI(); });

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
      const b64 = btoa(unescape(encodeURIComponent(code)));
      const prevBtn = lang === "html" || lang === "svg"
        ? `<button class="code-btn" type="button" data-preview="${b64}">Preview</button>`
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
      if (s.includes("|") && /\n\|?[-:|\s]+\|/.test(s)) {
        const rows = s.split("\n").map((r) => r.trim()).filter(Boolean);
        if (rows.length >= 2) {
          const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          const hdr = cells(rows[0]).map((c) => `<th>${c}</th>`).join("");
          const body = rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
          return `<table><thead><tr>${hdr}</tr></thead><tbody>${body}</tbody></table>`;
        }
      }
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

function getConv() {
  return conversations.find((c) => c.id === activeConvId);
}

function createNewChat() {
  const c = {
    id: `conv_${Date.now()}`,
    title: "New Conversation",
    pinned: 0,
    archived: 0,
    projectContext: "",
    messages: [],
    updatedAt: Date.now(),
  };
  conversations.unshift(c);
  activeConvId = c.id;
  saveAll();
  renderConvList();
  renderMessages();
}

function renderConvList() {
  const q = convSearchInput.value.trim().toLowerCase();
  const sorted = [...conversations]
    .filter((c) => Boolean(c.archived) === showArchived)
    .filter((c) => !q || c.title.toLowerCase().includes(q))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));

  convList.innerHTML = "";
  sorted.forEach((c) => {
    const el = document.createElement("div");
    el.className = `conv-item${c.id === activeConvId ? " active" : ""}`;
    el.innerHTML = `
      <span class="conv-name">${c.pinned ? "&#128204; " : ""}${esc(c.title)}</span>
      <div class="conv-actions">
        <button class="conv-act" data-act="pin">${c.pinned ? "Unpin" : "Pin"}</button>
        <button class="conv-act" data-act="rename">Ed</button>
        <button class="conv-act" data-act="archive">${c.archived ? "Un" : "Ar"}</button>
        <button class="conv-act" data-act="del">&times;</button>
      </div>
    `;
    el.addEventListener("click", (e) => {
      const act = e.target.dataset?.act;
      if (!act) {
        activeConvId = c.id;
        renderConvList();
        renderMessages();
        closeMobileSidebar();
        return;
      }
      e.stopPropagation();
      if (act === "pin") c.pinned = c.pinned ? 0 : 1;
      else if (act === "archive") { c.archived = c.archived ? 0 : 1; if (activeConvId === c.id) activeConvId = null; }
      else if (act === "rename") {
        const next = window.prompt("Rename conversation:", c.title);
        if (next && next.trim()) c.title = next.trim();
      } else if (act === "del") {
        conversations = conversations.filter((x) => x.id !== c.id);
        if (activeConvId === c.id) activeConvId = conversations[0]?.id || null;
      }
      if (!conversations.length && !showArchived) createNewChat();
      else { saveAll(); renderConvList(); renderMessages(); }
    });
    convList.appendChild(el);
  });
}

function renderMessages() {
  const c = getConv();
  activeConvTitle.textContent = c ? c.title : "New Conversation";
  chatStream.innerHTML = "";
  if (!c || !c.messages.length) {
    chatStream.appendChild(emptyWelcome);
    emptyWelcome.classList.remove("hidden");
    return;
  }
  c.messages.forEach((m) => {
    if (m.role === "user") appendUserMsg(m);
    else {
      const ui = createAssistantUI(false);
      if (m.steps) {
        ui.agentPanel.classList.remove("hidden");
        renderSteps(ui, m.steps);
      }
      if (m.thought) {
        ui.thoughtBox.classList.remove("hidden");
        ui.thoughtContent.textContent = m.thought;
      }
      ui.mdBody.innerHTML = renderMarkdown(m.content);
      if (m.images?.length) renderInlineImages(ui.mdBody, m.images);
      if (m.sources?.length) renderSources(ui.sourcesRow, m.sources);
      if (m.artifacts?.length) renderArtifacts(ui.artifactsRow, m.artifacts);
      wireMsgActions(ui, m);
    }
  });
  smartScroll();
}

function appendUserMsg(m) {
  emptyWelcome.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "msg-wrap user";
  wrap.innerHTML = `<div class="bubble-user">${esc(m.content)}</div><div class="msg-actions"><button class="msg-act" type="button" data-edit>Edit</button></div>`;
  wrap.querySelector("[data-edit]").onclick = () => {
    const next = window.prompt("Edit message:", m.content);
    if (!next || !next.trim()) return;
    const c = getConv();
    const idx = c.messages.findIndex((x) => x.id === m.id);
    if (idx >= 0) c.messages = c.messages.slice(0, idx);
    saveAll();
    renderMessages();
    sendMessage(next.trim());
  };
  chatStream.appendChild(wrap);
  smartScroll();
}

function createAssistantUI(showSkeleton = true) {
  emptyWelcome.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "msg-wrap";
  wrap.innerHTML = `
    <div class="bubble-assistant">
      <div class="agent-panel hidden">
        <div class="agent-panel-head">
          <span>&#9889; AGENT EXECUTION</span>
          <div class="agent-controls">
            <button class="ag-btn hidden" data-pause type="button">Pause</button>
            <button class="ag-btn hidden" data-resume type="button">Resume</button>
            <button class="ag-btn warn hidden" data-cancel type="button">Stop</button>
            <button class="ag-btn" data-toggle-agent type="button">Hide</button>
          </div>
        </div>
        <div class="progress-track"><div class="progress-fill"></div></div>
        <div class="agent-body">
          <div class="agent-steps"></div>
          <div class="agent-tools"></div>
          <div class="logs-box hidden"></div>
        </div>
      </div>
      <div class="thought-box hidden">
        <button class="thought-btn" type="button"><span>Reasoning</span><span>&#9662;</span></button>
        <div class="thought-content hidden"></div>
      </div>
      <div class="skeleton${showSkeleton ? "" : " hidden"}">
        <div class="skel-line s1"></div>
        <div class="skel-line s2"></div>
      </div>
      <div class="md-body"></div>
      <div class="artifacts-row hidden"></div>
      <div class="sources-row hidden"></div>
      <div class="msg-actions">
        <button class="msg-act" type="button" data-copy-msg>Copy</button>
        <button class="msg-act" type="button" data-regen>Regenerate</button>
        <button class="msg-act" type="button" data-cont>Continue</button>
      </div>
    </div>
  `;
  const thoughtBtn = wrap.querySelector(".thought-btn");
  const thoughtContent = wrap.querySelector(".thought-content");
  thoughtBtn.onclick = () => thoughtContent.classList.toggle("hidden");
  const agentBody = wrap.querySelector(".agent-body");
  wrap.querySelector("[data-toggle-agent]").onclick = (e) => {
    const h = agentBody.classList.toggle("hidden");
    e.target.textContent = h ? "Expand" : "Hide";
  };
  chatStream.appendChild(wrap);
  smartScroll();
  return {
    agentPanel: wrap.querySelector(".agent-panel"),
    progressFill: wrap.querySelector(".progress-fill"),
    agentSteps: wrap.querySelector(".agent-steps"),
    agentTools: wrap.querySelector(".agent-tools"),
    logsBox: wrap.querySelector(".logs-box"),
    pauseBtn: wrap.querySelector("[data-pause]"),
    resumeBtn: wrap.querySelector("[data-resume]"),
    cancelBtn: wrap.querySelector("[data-cancel]"),
    thoughtBox: wrap.querySelector(".thought-box"),
    thoughtContent,
    skeleton: wrap.querySelector(".skeleton"),
    mdBody: wrap.querySelector(".md-body"),
    artifactsRow: wrap.querySelector(".artifacts-row"),
    sourcesRow: wrap.querySelector(".sources-row"),
    copyMsgBtn: wrap.querySelector("[data-copy-msg]"),
    regenBtn: wrap.querySelector("[data-regen]"),
    contBtn: wrap.querySelector("[data-cont]"),
  };
}

function renderSteps(ui, steps) {
  ui.agentSteps.innerHTML = "";
  let done = 0;
  steps.forEach((s) => {
    if (s.status === "done") done++;
    const icon = s.status === "done" ? "✓" : s.status === "in_progress" ? "●" : s.status === "error" ? "✕" : "○";
    const row = document.createElement("div");
    row.className = "step-row";
    row.innerHTML = `<span class="step-left st-${s.status}"><span>${icon}</span><span>${esc(s.title)}</span></span><span class="st-${s.status}" style="font-size:0.74rem">${esc(s.detail || "")}</span>`;
    ui.agentSteps.appendChild(row);
  });
  ui.progressFill.style.width = `${steps.length ? Math.round((done / steps.length) * 100) : 0}%`;
}

function renderSources(row, sources) {
  row.classList.remove("hidden");
  row.innerHTML = "";
  const seen = new Set();
  sources.forEach((s) => {
    if (seen.has(s.url)) return;
    seen.add(s.url);
    const a = document.createElement("a");
    a.className = "chip-link";
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = s.title;
    row.appendChild(a);
  });
}

function renderArtifacts(row, artifacts) {
  row.classList.remove("hidden");
  row.innerHTML = "";
  artifacts.forEach((a) => {
    const link = document.createElement("a");
    link.className = "chip-link";
    link.href = a.url;
    link.download = a.filename;
    link.textContent = `Download ${a.filename}`;
    row.appendChild(link);
  });
}

function renderInlineImages(container, imgs) {
  imgs.forEach((src) => {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "Generated output";
    container.appendChild(img);
  });
}

function wireMsgActions(ui, msgObj) {
  ui.copyMsgBtn.onclick = async () => {
    await navigator.clipboard.writeText(msgObj.content || "");
    ui.copyMsgBtn.textContent = "Copied ✓";
    setTimeout(() => (ui.copyMsgBtn.textContent = "Copy"), 1300);
  };
  ui.regenBtn.onclick = () => {
    const c = getConv();
    const idx = c.messages.findIndex((x) => x.id === msgObj.id);
    if (idx > 0 && c.messages[idx - 1].role === "user") {
      const prev = c.messages[idx - 1].content;
      c.messages = c.messages.slice(0, idx - 1);
      saveAll();
      renderMessages();
      sendMessage(prev);
    }
  };
  ui.contBtn.onclick = () => sendMessage("Continue from where you stopped.");
}

/* Browser Sandbox Tools */
function runSandboxedJs(code) {
  return new Promise((resolve) => {
    const src = `self.onmessage=(e)=>{try{const fn=new Function(e.data);let r=fn();if(r===undefined)r=(0,eval)(e.data);self.postMessage({ok:true,result:r});}catch(err){self.postMessage({ok:false,error:err.message});}};`;
    const blob = new Blob([src], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const w = new Worker(url);
    const t = setTimeout(() => { w.terminate(); URL.revokeObjectURL(url); resolve({ error: "Timed out" }); }, 3000);
    w.onmessage = (e) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(url); resolve(e.data); };
    w.postMessage(code);
  });
}

function analyzeCsvText(raw) {
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length < 2) return { row_count: 0, columns: [] };
  const cols = lines[0].split(",").map((c) => c.trim());
  const rows = lines.slice(1).map((l) => l.split(",").map((v) => v.trim()));
  const stats = {};
  cols.forEach((col, ci) => {
    const nums = rows.map((r) => Number(r[ci])).filter((n) => !Number.isNaN(n) && rows[0][ci] !== "");
    if (nums.length >= Math.max(1, rows.length / 2)) {
      const sum = nums.reduce((a, b) => a + b, 0);
      stats[col] = {
        count: nums.length,
        min: Math.min(...nums),
        max: Math.max(...nums),
        mean: Number((sum / nums.length).toFixed(3)),
        sum: Number(sum.toFixed(3)),
      };
    }
  });
  return { row_count: rows.length, columns: cols, numeric_stats: stats };
}

function buildSvgChart(title, labels, values) {
  const items = labels.map((l, i) => [l, Number(values[i] || 0)]).slice(0, 12);
  const maxV = Math.max(...items.map((x) => Math.abs(x[1])), 1);
  const w = 620, h = 260, padL = 44, padB = 46, padT = 40;
  const plotW = w - padL - 20, plotH = h - padB - padT;
  const step = plotW / Math.max(1, items.length);
  const bw = Math.max(16, Math.floor(step * 0.6));
  const bars = items.map(([lbl, val], i) => {
    const bh = Math.round((Math.max(0, val) / maxV) * plotH);
    const x = Math.round(padL + i * step + (step - bw) / 2);
    const y = Math.round(padT + plotH - bh);
    return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="6" fill="#38bdf8"/><text x="${x + bw / 2}" y="${Math.max(15, y - 5)}" text-anchor="middle" fill="#e2e8f0" font-size="11">${val}</text><text x="${x + bw / 2}" y="${h - 20}" text-anchor="middle" fill="#94a3b8" font-size="11">${esc(String(lbl).slice(0, 10))}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" style="width:100%;max-width:${w}px;background:#0b111c;border-radius:12px;border:1px solid #1e293b"><text x="18" y="25" fill="#f8fafc" font-size="14" font-weight="700">${esc(title)}</text>${bars}</svg>`;
}

/* Attachments */
function renderAttachmentBar() {
  attachmentBar.innerHTML = "";
  attachmentBar.classList.toggle("hidden", !pendingAttachments.length);
  pendingAttachments.forEach((a) => {
    const chip = document.createElement("div");
    chip.className = "att-chip";
    chip.innerHTML = `<span>${esc(a.filename)}</span><button type="button">&times;</button>`;
    chip.querySelector("button").onclick = () => {
      pendingAttachments = pendingAttachments.filter((x) => x.id !== a.id);
      renderAttachmentBar();
    };
    attachmentBar.appendChild(chip);
  });
}

async function attachFiles(files) {
  for (const f of files) {
    const id = `att_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    if (f.type.startsWith("image/")) {
      const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
      pendingAttachments.push({ id, filename: f.name, mime: f.type, b64: dataUrl.split(",")[1], text: "" });
    } else {
      const text = await f.text();
      pendingAttachments.push({ id, filename: f.name, mime: f.type || "text/plain", text: text.slice(0, 30000), b64: "" });
    }
    renderAttachmentBar();
  }
}

/* Gemini API Calls */
async function streamGemini(payload, signal, onThought, onText, onSources) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:streamGenerateContent?alt=sse`,
    { method: "POST", headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" }, signal, body: JSON.stringify(payload) }
  );
  if (!res.ok) throw new Error(`Gemini API ${res.status}: ${(await res.text()).slice(0, 260)}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const rawParts = [];
  const toolCalls = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const body = line.slice(5).trim();
      if (!body || body === "[DONE]") continue;
      const chunk = JSON.parse(body);
      const um = chunk.usageMetadata;
      if (um) {
        usageStats.promptTokens += um.promptTokenCount || 0;
        usageStats.completionTokens += um.candidatesTokenCount || 0;
      }
      const cand = (chunk.candidates || [])[0];
      if (!cand) continue;
      for (const p of cand.content?.parts || []) {
        rawParts.push(p);
        if (p.thought && p.text !== undefined) onThought(p.text);
        else if (p.text !== undefined) onText(p.text);
        else if (p.functionCall) toolCalls.push(p.functionCall);
      }
      const srcs = (cand.groundingMetadata?.groundingChunks || [])
        .filter((c) => c.web?.uri)
        .map((c) => ({ title: c.web.title || c.web.uri, url: c.web.uri }));
      if (srcs.length) onSources(srcs);
    }
  }
  usageStats.requests += 1;
  saveAll();
  return { rawParts, toolCalls };
}

async function generateImage(prompt) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
    }
  );
  if (!res.ok) throw new Error(`Image API ${res.status}: ${(await res.text()).slice(0, 220)}`);
  const data = await res.json();
  const imgs = [];
  const txt = [];
  for (const p of (data.candidates || [{}])[0].content?.parts || []) {
    if (p.inlineData) imgs.push(`data:${p.inlineData.mimeType || "image/png"};base64,${p.inlineData.data}`);
    else if (p.text) txt.push(p.text);
  }
  return { imgs, caption: txt.join("\n") };
}

async function waitWhilePaused() {
  while (paused && !cancelled) await new Promise((r) => setTimeout(r, 200));
  return !cancelled;
}

function waitForApproval(approvalId) {
  return new Promise((resolve) => {
    approvalWaiters.set(approvalId, resolve);
  });
}

async function sendMessage(promptText) {
  if (!promptText.trim() || activeAbort) return;
  if (!activeConvId) createNewChat();
  const conv = getConv();
  if (conv.title === "New Conversation") conv.title = promptText.slice(0, 44);
  conv.updatedAt = Date.now();

  const atts = [...pendingAttachments];
  pendingAttachments = [];
  renderAttachmentBar();

  const attSummary = atts.map((a) => (a.text ? `[Attached ${a.filename} id=${a.id}]\n${a.text.slice(0, 4000)}` : `[Attached image ${a.filename}]`)).join("\n\n");
  const fullUserPrompt = attSummary ? `${promptText}\n\n${attSummary}` : promptText;
  const uMsg = { id: `m_${Date.now()}`, role: "user", content: promptText };
  conv.messages.push(uMsg);
  saveAll();
  renderConvList();
  activeConvTitle.textContent = conv.title;
  appendUserMsg(uMsg);

  const ui = createAssistantUI(true);
  activeAbort = new AbortController();
  paused = false;
  cancelled = false;
  sendBtn.classList.add("hidden");
  stopBtn.classList.remove("hidden");
  streamStatus.classList.remove("hidden");
  streamStatus.textContent = agentMode ? "Agent Planning..." : "Thinking...";

  let textAcc = "";
  let thoughtAcc = "";
  let sourcesAcc = [];
  let artifactsAcc = [];
  let imgsAcc = [];
  let steps = null;

  try {
    if (imageMode && !agentMode) {
      streamStatus.textContent = "Generating image...";
      const g = await generateImage(promptText);
      ui.skeleton.classList.add("hidden");
      imgsAcc = g.imgs;
      textAcc = g.caption || `Generated image for: *${promptText}*`;
      ui.mdBody.innerHTML = renderMarkdown(textAcc);
      renderInlineImages(ui.mdBody, imgsAcc);
    } else {
      const memLine = memories.length ? `User Memories:\n${memories.map((m) => `- ${m.key}: ${m.value}`).join("\n")}\n\n` : "";
      const ctxLine = conv.projectContext ? `Project Context:\n${conv.projectContext}\n\n` : "";
      const sys = `${agentMode ? "You are AUTO AGENT (Browser Edition) with real sandbox, CSV, SVG chart, and memory tools. Execute tasks step-by-step and never fabricate tool outputs." : "You are AUTO AGENT in standard mode."} ${memLine}${ctxLine}`;

      const recent = conv.messages.slice(-18);
      const contents = recent.map((m, idx) => {
        const parts = [{ text: idx === recent.length - 1 ? fullUserPrompt : m.content }];
        if (idx === recent.length - 1) {
          atts.filter((a) => a.b64).forEach((a) => parts.push({ inlineData: { mimeType: a.mime, data: a.b64 } }));
        }
        return { role: m.role === "assistant" ? "model" : "user", parts };
      });

      if (agentMode) {
        steps = [
          { title: "Understand request", status: "done", detail: "Parsed objective" },
          { title: "Plan workflow", status: "done", detail: "Selected tools" },
          { title: "Execute tools", status: "in_progress", detail: "Running" },
          { title: "Review & verify", status: "pending", detail: "" },
          { title: "Deliver result", status: "pending", detail: "" },
        ];
        ui.agentPanel.classList.remove("hidden");
        ui.logsBox.classList.remove("hidden");
        ui.pauseBtn.classList.remove("hidden");
        ui.cancelBtn.classList.remove("hidden");
        renderSteps(ui, steps);
        ui.pauseBtn.onclick = () => { paused = true; ui.pauseBtn.classList.add("hidden"); ui.resumeBtn.classList.remove("hidden"); streamStatus.textContent = "Paused"; };
        ui.resumeBtn.onclick = () => { paused = false; ui.resumeBtn.classList.add("hidden"); ui.pauseBtn.classList.remove("hidden"); streamStatus.textContent = "Resumed"; };
        ui.cancelBtn.onclick = () => { cancelled = true; activeAbort.abort(); };
      }

      const reqApprove = document.getElementById("approveCheck").checked;
      for (let turn = 0; turn < (agentMode ? 8 : 1); turn++) {
        if (!(await waitWhilePaused())) break;
        const payload = { systemInstruction: { parts: [{ text: sys }] }, contents, generationConfig: { thinkingConfig: { includeThoughts: true } } };
        if (agentMode) payload.tools = [{ functionDeclarations: AGENT_TOOLS }];
        else if (webSearchMode) payload.tools = [{ googleSearch: {} }];

        const { rawParts, toolCalls } = await streamGemini(
          payload,
          activeAbort.signal,
          (t) => { ui.skeleton.classList.add("hidden"); ui.thoughtBox.classList.remove("hidden"); thoughtAcc += t; ui.thoughtContent.textContent = thoughtAcc; },
          (t) => { ui.skeleton.classList.add("hidden"); textAcc += t; ui.mdBody.innerHTML = renderMarkdown(textAcc); smartScroll(); },
          (s) => { sourcesAcc = sourcesAcc.concat(s); renderSources(ui.sourcesRow, sourcesAcc); }
        );

        if (rawParts.length) contents.push({ role: "model", parts: rawParts });
        if (!toolCalls.length) break;

        const respParts = [];
        for (const tc of toolCalls) {
          const aid = `ap_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
          const needsApp = reqApprove && ["run_js", "write_sandbox_file"].includes(tc.name);
          const box = document.createElement("div");
          box.className = "tool-box";
          box.innerHTML = `
            <div class="tool-head"><strong>&#9889; ${esc(tc.name)}</strong><span class="${needsApp ? "st-in_progress" : "st-in_progress"}">${needsApp ? "awaiting approval" : "running"}</span></div>
            <div class="tool-args">${esc(JSON.stringify(tc.args || {}))}</div>
            <div class="approval-row${needsApp ? "" : " hidden"}"><button class="btn-approve" type="button">Approve &amp; Run</button><button class="btn-reject" type="button">Reject</button></div>
          `;
          const stEl = box.querySelector(".tool-head span");
          const appRow = box.querySelector(".approval-row");
          ui.agentTools.appendChild(box);
          ui.logsBox.textContent += `[tool] ${tc.name}\n`;

          let approved = true;
          if (needsApp) {
            approved = await new Promise((resolve) => {
              box.querySelector(".btn-approve").onclick = () => { appRow.classList.add("hidden"); resolve(true); };
              box.querySelector(".btn-reject").onclick = () => { appRow.classList.add("hidden"); resolve(false); };
            });
          }

          let out;
          if (!approved) {
            out = { rejected_by_user: true };
            stEl.className = "st-error";
            stEl.textContent = "rejected";
          } else {
            stEl.textContent = "running";
            if (tc.name === "run_js") out = await runSandboxedJs(String(tc.args?.code || ""));
            else if (tc.name === "analyze_csv") {
              const found = atts.find((a) => a.id === tc.args?.attachment_id) || atts[0];
              out = found ? analyzeCsvText(found.text) : { error: "CSV attachment not found" };
            } else if (tc.name === "generate_chart_svg") {
              const svg = buildSvgChart(String(tc.args?.title || "Chart"), tc.args?.labels || [], tc.args?.values || []);
              const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
              artifactsAcc.push({ filename: "chart.svg", url: blobUrl });
              renderArtifacts(ui.artifactsRow, artifactsAcc);
              const div = document.createElement("div");
              div.innerHTML = svg;
              ui.mdBody.after(div);
              out = { ok: true, chart: "rendered inline" };
            } else if (tc.name === "write_sandbox_file") {
              vfs[tc.args.path] = String(tc.args.content || "");
              saveAll();
              const blobUrl = URL.createObjectURL(new Blob([vfs[tc.args.path]], { type: "text/plain" }));
              artifactsAcc.push({ filename: tc.args.path, url: blobUrl });
              renderArtifacts(ui.artifactsRow, artifactsAcc);
              out = { ok: true, path: tc.args.path, bytes: vfs[tc.args.path].length };
            } else if (tc.name === "read_sandbox_file") {
              out = tc.args.path in vfs ? { path: tc.args.path, content: vfs[tc.args.path] } : { error: "Not found" };
            } else if (tc.name === "list_sandbox_files") {
              out = { files: Object.keys(vfs) };
            } else if (tc.name === "save_memory") {
              memories.push({ id: `mem_${Date.now()}`, key: tc.args.key, value: tc.args.value });
              saveAll();
              out = { ok: true };
            } else out = { error: "Unknown tool" };

            const ok = !out.error;
            stEl.className = ok ? "st-done" : "st-error";
            stEl.textContent = ok ? "done" : "error";
            ui.logsBox.textContent += `[result] ${JSON.stringify(out).slice(0, 180)}\n`;
          }
          const fr = { name: tc.name, response: out };
          if (tc.id) fr.id = tc.id;
          respParts.push({ functionResponse: fr });
        }
        contents.push({ role: "user", parts: respParts });
      }
      if (steps) {
        steps[2].status = "done";
        steps[3].status = "done";
        steps[4].status = "done";
        renderSteps(ui, steps);
        ui.pauseBtn.classList.add("hidden");
        ui.resumeBtn.classList.add("hidden");
        ui.cancelBtn.classList.add("hidden");
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      ui.skeleton.classList.add("hidden");
      textAcc += `\n\n**Error:** ${err.message}`;
      ui.mdBody.innerHTML = renderMarkdown(textAcc);
    }
  } finally {
    const aMsg = { id: `m_${Date.now()}`, role: "assistant", content: textAcc, thought: thoughtAcc, steps, sources: sourcesAcc, artifacts: artifactsAcc, images: imgsAcc };
    conv.messages.push(aMsg);
    saveAll();
    wireMsgActions(ui, aMsg);
    activeAbort = null;
    sendBtn.classList.remove("hidden");
    stopBtn.classList.add("hidden");
    streamStatus.classList.add("hidden");
  }
}

/* Event Bindings */
sendBtn.onclick = () => {
  const v = promptInput.value.trim();
  if (!v) return;
  promptInput.value = "";
  promptInput.style.height = "auto";
  sendMessage(v);
};

promptInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendBtn.click(); }
});
promptInput.addEventListener("input", () => {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 170)}px`;
});
stopBtn.onclick = () => { cancelled = true; if (activeAbort) activeAbort.abort(); };

document.getElementById("attachBtn").onclick = () => document.getElementById("fileInput").click();
document.getElementById("fileInput").onchange = (e) => { if (e.target.files?.length) attachFiles(e.target.files); e.target.value = ""; };

const dropZone = document.getElementById("dropZone");
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
dropZone.addEventListener("drop", (e) => { e.preventDefault(); dropZone.classList.remove("drag-over"); if (e.dataTransfer.files?.length) attachFiles(e.dataTransfer.files); });

document.getElementById("voiceBtn").onclick = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return alert("Speech recognition not supported in this browser.");
  const r = new SR();
  r.lang = "en-US";
  streamStatus.classList.remove("hidden");
  streamStatus.textContent = "Listening...";
  r.onresult = (ev) => { promptInput.value = `${promptInput.value} ${ev.results[0][0].transcript}`.trim(); streamStatus.classList.add("hidden"); };
  r.onerror = () => streamStatus.classList.add("hidden");
  r.start();
};

chatStream.addEventListener("click", async (e) => {
  const copyB64 = e.target.dataset?.copy;
  if (copyB64) {
    await navigator.clipboard.writeText(decodeURIComponent(escape(atob(copyB64))));
    e.target.textContent = "Copied ✓";
    setTimeout(() => (e.target.textContent = "Copy"), 1300);
  }
  const prevB64 = e.target.dataset?.preview;
  if (prevB64) {
    const codeCard = e.target.closest(".code-card");
    const existing = codeCard.parentNode.querySelector(".preview-iframe");
    if (existing) { existing.remove(); return; }
    const iframe = document.createElement("iframe");
    iframe.className = "preview-iframe";
    iframe.sandbox = "allow-scripts";
    iframe.srcdoc = decodeURIComponent(escape(atob(prevB64)));
    codeCard.after(iframe);
  }
});

const moreToolsMenu = document.getElementById("moreToolsMenu");
document.getElementById("moreToolsBtn").onclick = () => moreToolsMenu.classList.toggle("hidden");
document.addEventListener("click", (e) => { if (!e.target.closest(".more-menu-wrap")) moreToolsMenu.classList.add("hidden"); });
document.getElementById("continueBtn").onclick = () => { moreToolsMenu.classList.add("hidden"); sendMessage("Continue from your previous response."); };
document.getElementById("projectCtxBtn").onclick = () => {
  moreToolsMenu.classList.add("hidden");
  const c = getConv();
  if (!c) return;
  const n = window.prompt("Project Context:", c.projectContext || "");
  if (n !== null) { c.projectContext = n; saveAll(); }
};

function downloadFile(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}
document.getElementById("exportMdBtn").onclick = () => {
  const c = getConv();
  if (!c) return;
  const md = `# ${c.title}\n\n` + c.messages.map((m) => `**${m.role.toUpperCase()}**:\n\n${m.content}`).join("\n\n---\n\n");
  downloadFile(`${c.id}.md`, md, "text/markdown");
};
document.getElementById("exportJsonBtn").onclick = () => {
  moreToolsMenu.classList.add("hidden");
  const c = getConv();
  if (c) downloadFile(`${c.id}.json`, JSON.stringify(c, null, 2), "application/json");
};

document.querySelectorAll(".hint-chip").forEach((c) => {
  c.onclick = () => {
    agentMode = c.dataset.agent === "1";
    webSearchMode = c.dataset.search === "1";
    syncModeUI();
    sendMessage(c.dataset.prompt);
  };
});

document.getElementById("newChatBtn").onclick = createNewChat;
convSearchInput.oninput = renderConvList;
document.getElementById("toggleArchivedBtn").onclick = (e) => { showArchived = !showArchived; e.target.classList.toggle("active", showArchived); renderConvList(); };

function closeMobileSidebar() { sidebar.classList.remove("open"); sidebarBackdrop.classList.add("hidden"); }
document.getElementById("mobileMenuBtn").onclick = () => {
  if (window.innerWidth <= 820) { sidebar.classList.toggle("open"); sidebarBackdrop.classList.toggle("hidden", !sidebar.classList.contains("open")); }
  else sidebar.classList.toggle("collapsed");
};
sidebarBackdrop.onclick = closeMobileSidebar;

document.querySelectorAll("[data-close-info]").forEach((el) => { el.onclick = () => infoModal.classList.add("hidden"); });
document.getElementById("openMemoryBtn").onclick = () => {
  infoModalTitle.textContent = "Memory Manager";
  infoModalBody.innerHTML = `
    <form id="memForm" class="row-actions"><input id="mk" placeholder="Key" required /><input id="mv" placeholder="Value..." style="flex:2" required /><button class="btn-secondary" type="submit">Save</button></form>
    ${memories.map((m) => `<div class="prov-row"><strong>${esc(m.key)}</strong><span>${esc(m.value)}</span><button class="btn-secondary" data-dm="${m.id}">Delete</button></div>`).join("") || "<p>No memories yet.</p>"}
  `;
  infoModal.classList.remove("hidden");
  document.getElementById("memForm").onsubmit = (e) => {
    e.preventDefault();
    memories.push({ id: `mem_${Date.now()}`, key: document.getElementById("mk").value, value: document.getElementById("mv").value });
    saveAll();
    document.getElementById("openMemoryBtn").click();
  };
  infoModalBody.querySelectorAll("[data-dm]").forEach((b) => {
    b.onclick = () => { memories = memories.filter((x) => x.id !== b.dataset.dm); saveAll(); document.getElementById("openMemoryBtn").click(); };
  });
};

document.getElementById("openUsageBtn").onclick = () => {
  infoModalTitle.textContent = "Browser Session Usage";
  infoModalBody.innerHTML = `<div class="prov-row"><strong>Requests</strong><span>${usageStats.requests}</span></div><div class="prov-row"><strong>Prompt Tokens</strong><span>${usageStats.promptTokens}</span></div><div class="prov-row"><strong>Completion Tokens</strong><span>${usageStats.completionTokens}</span></div>`;
  infoModal.classList.remove("hidden");
};

document.getElementById("openSetupBtn").onclick = () => {
  infoModalTitle.textContent = "Architecture & Full-Stack Repo";
  infoModalBody.innerHTML = `<p>This is the static GitHub Pages Browser Edition of <strong>AUTO AGENT</strong> (using client-side SSE, Web Search Grounding, Image Generation, CSV analysis, SVG charts, and Web Worker JS sandbox).</p><p>Your full Python + SQLite + Headless Chrome + Linux Sandbox backend is saved privately in <code>DFROXT/auto-agent</code>.</p>`;
  infoModal.classList.remove("hidden");
};

document.getElementById("logoutBtn").onclick = () => { sessionStorage.removeItem("aa_web_api_key"); apiKey = ""; authModal.classList.remove("hidden"); };
authForm.onsubmit = async (e) => {
  e.preventDefault();
  authErr.classList.add("hidden");
  const candidate = document.getElementById("authPassInput").value.trim();
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=5", { headers: { "x-goog-api-key": candidate } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    apiKey = candidate;
    sessionStorage.setItem("aa_web_api_key", apiKey);
    authModal.classList.add("hidden");
  } catch (err) {
    authErr.textContent = `Invalid Gemini API key (${err.message})`;
    authErr.classList.remove("hidden");
  }
};

syncModeUI();
if (!conversations.length) createNewChat();
else { activeConvId = conversations[0].id; renderConvList(); renderMessages(); }
if (!apiKey) authModal.classList.remove("hidden");
