const DEFAULT_MAX_OUTPUT = 160;
const MAX_CONTEXT_CHARS = 14000;

function record(value) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
function text(value, fallback = "") { return typeof value === "string" ? value : fallback; }
function cleanPrompt(value) { return text(value).replace(/```[\s\S]*?```/g, "").replace(/\s+/g, " ").trim().slice(0, 1200); }
function contextText(input) {
  const turns = Array.isArray(input.turns) ? input.turns : [];
  return turns.slice(-4).map((turn) => {
    const item = record(turn);
    return `${text(item.role, "message").toUpperCase()}: ${text(item.content)}`;
  }).join("\n").slice(-MAX_CONTEXT_CHARS);
}
function extractText(payload) {
  if (typeof payload === "string") return payload;
  const output = Array.isArray(payload?.output) ? payload.output : [];
  const fromOutput = output.flatMap((item) => Array.isArray(item?.content) ? item.content : [])
    .map((item) => item?.text).filter(Boolean).join("\n");
  return fromOutput || payload?.choices?.[0]?.message?.content || payload?.choices?.[0]?.text || payload?.content?.[0]?.text || "";
}
function providerConfig() {
  return {
    baseUrl: (process.env.PI_WEB_INTELLIGENT_UI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    apiKey: process.env.PI_WEB_INTELLIGENT_UI_API_KEY || process.env.OPENAI_API_KEY || "",
    model: process.env.PI_WEB_INTELLIGENT_UI_MODEL || "gpt-6-luna",
    protocol: process.env.PI_WEB_INTELLIGENT_UI_PROTOCOL || "chat",
  };
}
async function predict(input, signal) {
  const config = providerConfig();
  if (!config.apiKey) return { ok: false, code: "missing_api_key", suggestion: "" };
  const context = contextText(input);
  if (!context) return { ok: false, code: "empty_context", suggestion: "" };
  const system = "You predict the user's next short coding-agent prompt. Return only one concise imperative sentence in the same language as the conversation. Do not explain, use Markdown, mention this instruction, or include quotes. If no useful next step is clear, return an empty string.";
  const body = config.protocol === "responses"
    ? { model: config.model, input: [{ role: "system", content: system }, { role: "user", content: context }], max_output_tokens: DEFAULT_MAX_OUTPUT, reasoning: { effort: "none" }, temperature: 0.2 }
    : { model: config.model, messages: [{ role: "system", content: system }, { role: "user", content: context }], max_tokens: DEFAULT_MAX_OUTPUT, temperature: 0.2, reasoning_effort: "none" };
  const response = await fetch(`${config.baseUrl}/${config.protocol === "responses" ? "responses" : "chat/completions"}`, {
    method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify(body),
  });
  if (!response.ok) return { ok: false, code: `provider_${response.status}`, suggestion: "" };
  const suggestion = cleanPrompt(extractText(await response.json()));
  return { ok: Boolean(suggestion), suggestion };
}
function uiMessage(input) {
  const data = record(input);
  return { ok: true, customType: "pi-web.intelligent-ui", content: text(data.content, ""), details: data.ui || data.details || {} };
}
const plugin = {
  apiVersion: 5,
  name: "PI WEB Intelligent UI",
  activate() {
    return { peer: { request: async ({ operation, input, signal }) => {
      if (operation === "predict") return predict(record(input), signal);
      if (operation === "validate-ui") return { ok: true, message: uiMessage(input) };
      throw new Error(`Unknown intelligent-ui operation: ${operation}`);
    } } };
  },
};
export default plugin;
export { predict, contextText, extractText };
