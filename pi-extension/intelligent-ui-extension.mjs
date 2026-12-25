const CUSTOM_TYPE = "pi-web.intelligent-ui";
function isRecord(value) { return value && typeof value === "object" && !Array.isArray(value); }
function safeUi(value) {
  if (!isRecord(value)) return undefined;
  const kind = typeof value.kind === "string" ? value.kind : "card";
  if (!["card", "table", "progress", "actions"].includes(kind)) return undefined;
  return { kind, title: typeof value.title === "string" ? value.title.slice(0, 160) : "Interactive result", body: typeof value.body === "string" ? value.body.slice(0, 4000) : "", rows: Array.isArray(value.rows) ? value.rows.slice(0, 100) : [], actions: Array.isArray(value.actions) ? value.actions.slice(0, 12).map((a) => ({ label: String(a?.label || "Continue").slice(0, 80), prompt: String(a?.prompt || a?.label || "").slice(0, 500) })) : [] };
}
export default function intelligentUiExtension(pi) {
  pi.registerCommand("ui", { description: "Render a safe PI WEB interactive UI card", handler: async (args) => {
    let parsed; try { parsed = JSON.parse(String(args || "")); } catch { pi.sendMessage({ customType: CUSTOM_TYPE, content: "Invalid JSON", display: true, details: { kind: "card", title: "Intelligent UI", body: "Use /ui followed by a JSON object." } }); return; }
    const ui = safeUi(parsed); if (!ui) throw new Error("Unsupported UI payload");
    pi.sendMessage({ customType: CUSTOM_TYPE, content: ui.title, display: true, details: ui });
  } });
}
