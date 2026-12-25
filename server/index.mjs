import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import cors from "cors";
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { makeDashboard, textResult, UI_URI, safeText } from "./ui-schema.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML = await readFile(path.join(ROOT, "../ui/dashboard.html"), "utf8");
const sessions = new Map();
const AUTH_TOKEN = process.env.MCP_ACCESS_TOKEN || "";
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://gemini.google.com,https://g.co").split(",").map(x => x.trim()).filter(Boolean);

function createServer() {
  const server = new McpServer({ name: "gemini-intelligent-ui", version: "0.1.0" });
  registerAppResource(server, "Intelligent UI Dashboard", UI_URI, {
    description: "Secure declarative dashboard with cards, tables, charts, forms and actions",
    _meta: { ui: { prefersBorder: false, availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "inline" } }
  }, async () => ({ contents: [{ uri: UI_URI, mimeType: RESOURCE_MIME_TYPE, text: UI_HTML, _meta: { ui: { prefersBorder: false, csp: { resourceDomains: [], connectDomains: [] } } } }] }));

  registerAppTool(server, "show_intelligent_dashboard", {
    title: "Show Intelligent UI dashboard",
    description: "Generate an interactive dashboard with a card, table, chart, form and action buttons. Use this when the user asks for a rich visual result or workflow panel.",
    inputSchema: z.object({ title: z.string().optional(), body: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI } }
  }, async ({ title, body }) => textResult(makeDashboard({ title, body })));

  registerAppTool(server, "refresh_dashboard", {
    title: "Refresh dashboard",
    description: "Refresh the current dashboard data after a user action.",
    inputSchema: z.object({ reason: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } }
  }, async ({ reason }) => textResult(makeDashboard({ title: "刷新后的 Intelligent UI", body: safeText(reason, "数据已刷新，下面是最新状态。") })));

  registerAppTool(server, "confirm_action", {
    title: "Confirm workflow action",
    description: "Record an explicit user confirmation and return an updated status panel.",
    inputSchema: z.object({ goal: z.string().optional(), priority: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } }
  }, async ({ goal, priority }) => textResult(makeDashboard({ title: "操作已确认", body: `目标：${safeText(goal, "未指定")}，优先级：${safeText(priority, "中")}` })));

  return server;
}

const app = createMcpExpressApp({ host: process.env.HOST || "0.0.0.0" });
app.use(cors({ origin(origin, callback) { if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) return callback(null, true); return callback(new Error("Origin not allowed")); }, exposedHeaders: ["Mcp-Session-Id"], allowedHeaders: ["Content-Type", "Mcp-Session-Id", "Authorization", "Accept"] }));
app.use((req, res, next) => { if (req.path === "/health") return res.json({ ok: true, name: "gemini-intelligent-ui" }); next(); });
app.use("/mcp", (req, res, next) => {
  if (!AUTH_TOKEN) return next();
  const header = req.headers.authorization || "";
  if (header === `Bearer ${AUTH_TOKEN}`) return next();
  return res.status(401).json({ error: "Unauthorized", message: "Bearer access token required" });
});
app.post("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"];
  if (sessionId && sessions.has(sessionId)) return sessions.get(sessionId).transport.handleRequest(req, res, req.body);
  if (sessionId) return res.status(404).json({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
  if (!isInitializeRequest(req.body)) return res.status(400).json({ jsonrpc: "2.0", error: { code: -32000, message: "Initialize required" }, id: null });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: id => sessions.set(id, { transport }) });
  transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); };
  await createServer().connect(transport);
  return transport.handleRequest(req, res, req.body);
});
app.get("/mcp", async (req, res) => { const id = req.headers["mcp-session-id"]; if (!id || !sessions.has(id)) return res.status(400).end(); return sessions.get(id).transport.handleRequest(req, res); });
app.delete("/mcp", async (req, res) => { const id = req.headers["mcp-session-id"]; if (!id || !sessions.has(id)) return res.status(404).end(); return sessions.get(id).transport.handleRequest(req, res); });
const port = Number(process.env.PORT || 8787);
app.listen(port, () => console.log(`gemini-intelligent-ui MCP server listening on http://localhost:${port}/mcp`));
