const PLUGIN_ID = "pi-web.intelligent-ui";
const CONTROL_ID = "piwui.toggle";
const CUSTOM_TYPE = "pi-web.intelligent-ui";
let currentBackend;
let currentContext;
let disposed = false;
let enabled = true;
let suggestion = "";
let requestController;
let timer;
let activeEditor;
const touched = new WeakSet();

const isElement = (value) => value instanceof HTMLElement;
const getEditor = () => document.querySelector('textarea:not([disabled]), [contenteditable="true"]');
const getText = (editor) => editor?.tagName === "TEXTAREA" ? editor.value : editor?.innerText || editor?.textContent || "";
const setText = (editor, value) => {
  if (editor.tagName === "TEXTAREA") {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(editor, value);
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  } else {
    editor.textContent = value;
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  }
};
const recentTurns = () => [...document.querySelectorAll('[data-message-role], [data-role="message"], article')].slice(-4).map((node) => ({ role: node.getAttribute("data-message-role") || node.getAttribute("data-role") || "message", content: (node.textContent || "").trim().slice(0, 5000) })).filter((turn) => turn.content);
const insertPrompt = (value) => { const editor = getEditor(); if (!editor || !value) return; setText(editor, value); editor.focus?.(); };
const clearSuggestion = () => { suggestion = ""; renderGhost(); requestController?.abort(); };
function renderGhost() {
  const editor = activeEditor || getEditor();
  if (!editor) return;
  const host = editor.parentElement;
  if (!host) return;
  host.querySelectorAll(`.piwui-ghost[data-for="${CSS.escape(editor.tagName)}"]`).forEach((node) => node.remove());
  if (!suggestion || getText(editor)) return;
  host.classList.add("piwui-ghost-host");
  const ghost = document.createElement("div");
  ghost.className = "piwui-ghost";
  ghost.dataset.for = editor.tagName;
  ghost.textContent = suggestion;
  const label = document.createElement("span");
  label.className = "piwui-ghost-label";
  label.textContent = "Tab 接受";
  ghost.append(label);
  host.append(ghost);
}
async function predict() {
  if (!enabled || !currentBackend || disposed) return;
  const editor = getEditor();
  if (!editor || getText(editor).trim()) return;
  requestController?.abort();
  requestController = new AbortController();
  const result = await currentBackend.request("predict", { turns: recentTurns(), language: document.documentElement.lang || "zh-CN" }, { signal: requestController.signal }).catch(() => undefined);
  if (result?.ok && typeof result.suggestion === "string" && !getText(editor).trim()) { suggestion = result.suggestion; activeEditor = editor; renderGhost(); }
}
function schedulePredict() { clearTimeout(timer); timer = setTimeout(() => { void predict(); }, 650); }
function attachEditor(editor) {
  if (!isElement(editor) || touched.has(editor)) return;
  touched.add(editor); activeEditor = editor;
  editor.addEventListener("input", () => { if (getText(editor)) clearSuggestion(); else schedulePredict(); });
  editor.addEventListener("focus", () => { if (!getText(editor)) schedulePredict(); });
  editor.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && suggestion) { event.preventDefault(); clearSuggestion(); return; }
    if (event.key === "Tab" && suggestion && !getText(editor)) { event.preventDefault(); setText(editor, suggestion); suggestion = ""; renderGhost(); }
  }, true);
  schedulePredict();
}
function installDomBridge() {
  const scan = () => { const editor = getEditor(); if (editor) attachEditor(editor); renderGhost(); };
  scan();
  const observer = new MutationObserver(scan);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  return () => { observer.disconnect(); clearTimeout(timer); requestController?.abort(); document.querySelectorAll(".piwui-ghost").forEach((node) => node.remove()); };
}
function customMessageRenderer(html) {
  return ({ entry }) => {
    const details = entry?.details;
    if (!details || typeof details !== "object") return undefined;
    const kind = details.kind || details.type || "card";
    const title = typeof details.title === "string" ? details.title : "Interactive result";
    const body = typeof details.body === "string" ? details.body : "";
    const actions = Array.isArray(details.actions) ? details.actions : [];
    const rows = Array.isArray(details.rows) ? details.rows : [];
    return html`<section class="piwui-card" data-piwui-kind=${kind}><h3>${title}</h3>${body ? html`<p>${body}</p>` : undefined}${rows.length ? html`<table class="piwui-table"><tbody>${rows.map((row) => html`<tr>${(Array.isArray(row) ? row : [row]).map((cell) => html`<td>${String(cell ?? "")}</td>`)}</tr>`)}</tbody></table>` : undefined}${actions.map((action) => html`<button @click=${() => insertPrompt(String(action.prompt || action.label || ""))}>${String(action.label || "Continue")}</button>`)}</section>`;
  };
}
const plugin = {
  apiVersion: 5,
  name: "PI WEB Intelligent UI",
  activate(context) {
    currentContext = context;
    return {
      contributions: {
        stylesheets: [{ id: "piwui.styles", url: new URL("./styles.css", import.meta.url).href }],
        composerModelControls: [{ id: CONTROL_ID, create(modelContext) {
          currentBackend = modelContext.backend;
          const button = document.createElement("button");
          button.className = "piwui-control"; button.type = "button"; button.textContent = "✨ 预测"; button.title = "切换 Tab 提示词预测";
          button.dataset.active = String(enabled); button.addEventListener("click", () => { enabled = !enabled; button.dataset.active = String(enabled); if (!enabled) clearSuggestion(); else schedulePredict(); });
          modelContext.signal.addEventListener("abort", () => { if (currentBackend === modelContext.backend) currentBackend = undefined; }, { once: true });
          return button;
        } }],
        transcriptRenderers: [{ id: "piwui.custom-message", target: "custom-message", customType: CUSTOM_TYPE, render: customMessageRenderer(context.html) }],
      },
      start() { const cleanup = installDomBridge(); context.lifetimeSignal?.addEventListener("abort", () => { disposed = true; cleanup(); }, { once: true }); },
      dispose() { disposed = true; clearSuggestion(); },
    };
  },
};
export default plugin;
