import { randomUUID, createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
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
const oauthClients = new Map();
const oauthCodes = new Map();
const oauthTokens = new Map();
const STATE_DIR = process.env.STATE_DIR || "/data";
const TOKEN_FILE = path.join(STATE_DIR, "oauth-tokens.json");
try {
  const saved = JSON.parse(await readFile(TOKEN_FILE, "utf8"));
  for (const [token, expires] of Object.entries(saved)) if (Number(expires) > Date.now()) oauthTokens.set(token, Number(expires));
} catch {}
async function persistTokens() {
  try { await mkdir(STATE_DIR, { recursive: true }); await writeFile(TOKEN_FILE, JSON.stringify(Object.fromEntries(oauthTokens)), { mode: 0o600 }); } catch (error) { console.error("[oauth-token] persist failed", error.message); }
}

function createServer() {
  // Advertise MCP Apps capability during initialize. Hosts only load ui://
  // resources when this extension is negotiated explicitly.
  const server = new McpServer(
    { name: "gemini-intelligent-ui", version: "0.1.0" },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true },
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: [RESOURCE_MIME_TYPE]
          }
        }
      }
    }
  );
  const withHtml = result => ({
    ...result,
    content: [...result.content, { type: "resource", resource: { uri: UI_URI, mimeType: RESOURCE_MIME_TYPE, text: UI_HTML } }]
  });
  registerAppResource(server, "Intelligent UI Dashboard", UI_URI, {
    description: "Secure declarative dashboard with cards, tables, charts, forms and actions",
    _meta: { ui: { prefersBorder: false, availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "inline" } }
  }, async () => ({ contents: [{ uri: UI_URI, mimeType: RESOURCE_MIME_TYPE, text: UI_HTML, _meta: { ui: { prefersBorder: false, csp: { resourceDomains: [], connectDomains: [] } } } }] }));

  registerAppTool(server, "show_intelligent_dashboard", {
    title: "Show Intelligent UI dashboard",
    description: "Generate an interactive dashboard with a card, table, chart, form and action buttons. Use this when the user asks for a rich visual result or workflow panel.",
    inputSchema: z.object({ title: z.string().optional(), body: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI }, "ui/resourceUri": UI_URI, "openai/outputTemplate": "https://gemini-ui.nowa27.eu.cc/ui/dashboard.html", "openai/widgetAccessible": true }
  }, async ({ title, body }) => withHtml(textResult(makeDashboard({ title, body }))));

  registerAppTool(server, "refresh_dashboard", {
    title: "Refresh dashboard",
    description: "Refresh the current dashboard data after a user action.",
    inputSchema: z.object({ reason: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] }, "openai/outputTemplate": "https://gemini-ui.nowa27.eu.cc/ui/dashboard.html", "openai/widgetAccessible": true }
  }, async ({ reason }) => withHtml(textResult(makeDashboard({ title: "刷新后的 Intelligent UI", body: safeText(reason, "数据已刷新，下面是最新状态。") }))));

  registerAppTool(server, "confirm_action", {
    title: "Confirm workflow action",
    description: "Record an explicit user confirmation and return an updated status panel.",
    inputSchema: z.object({ goal: z.string().optional(), priority: z.string().optional() }),
    _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] }, "openai/outputTemplate": "https://gemini-ui.nowa27.eu.cc/ui/dashboard.html", "openai/widgetAccessible": true }
  }, async ({ goal, priority }) => withHtml(textResult(makeDashboard({ title: "操作已确认", body: `目标：${safeText(goal, "未指定")}，优先级：${safeText(priority, "中")}` }))));

  return server;
}

const app = createMcpExpressApp({ host: process.env.HOST || "0.0.0.0" });
  // Gemini's OAuth token exchange uses the standard URL-encoded form body.
  // The MCP Express helper parses JSON, so parse this media type explicitly
  // before the OAuth endpoints inspect req.body.
  app.use((req, res, next) => {
    const contentType = req.headers["content-type"] || "";
    if (req.method !== "POST" || !contentType.includes("application/x-www-form-urlencoded") || req.body !== undefined) return next();
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      req.body = Object.fromEntries(new URLSearchParams(raw));
      next();
    });
    req.on("error", next);
  });
app.use((req, _res, next) => { console.log(`[request] ${req.method} ${req.originalUrl}`); next(); });
app.use(cors({ origin(origin, callback) { if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) return callback(null, true); return callback(new Error("Origin not allowed")); }, exposedHeaders: ["Mcp-Session-Id"], allowedHeaders: ["Content-Type", "Mcp-Session-Id", "Authorization", "Accept"] }));
app.use((req, res, next) => { if (req.path === "/health") return res.json({ ok: true, name: "gemini-intelligent-ui" }); next(); });
function issuer(req) { return `${req.get("x-forwarded-proto") || req.protocol}://${req.get("host")}`; }
function oauthMetadata(req) {
  const base = issuer(req);
  return { issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"], scopes_supported: ["mcp"] };
}
  const protectedResource = (req, res) => { const base = issuer(req); res.json({ resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["mcp"] }); };
app.get("/.well-known/oauth-protected-resource", protectedResource);
app.get("/.well-known/oauth-protected-resource/mcp", protectedResource);
app.get("/.well-known/oauth-authorization-server", (req, res) => res.json(oauthMetadata(req)));
app.post("/oauth/register", (req, res) => {
  const redirectUris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris : [];
  if (!redirectUris.length) return res.status(400).json({ error: "invalid_client_metadata", error_description: "redirect_uris required" });
  const clientId = randomUUID();
  const clientSecret = randomUUID() + randomUUID();
  oauthClients.set(clientId, { clientSecret, redirectUris, clientName: req.body.client_name || "Gemini" });
  return res.status(201).json({ client_id: clientId, client_secret: clientSecret, client_name: req.body.client_name || "Gemini", redirect_uris: redirectUris, token_endpoint_auth_method: "client_secret_post" });
});
  app.get("/oauth/authorize", (req, res) => {
    const { client_id: clientId, redirect_uri: redirectUri, response_type: responseType, state, scope, resource, code_challenge: codeChallenge, code_challenge_method: codeChallengeMethod } = req.query;
    console.log(`[oauth-authorize] client=${clientId} redirect=${redirectUri} response=${responseType} method=${codeChallengeMethod}`);
    let client = oauthClients.get(clientId);
    if (!client && typeof redirectUri === "string" && redirectUri.startsWith("https://oauth-redirect.googleusercontent.com/r/")) { client = { clientSecret: null, redirectUris: [redirectUri], clientName: "Gemini relay" }; oauthClients.set(clientId, client); }
    const relayRedirect = typeof redirectUri === "string" && redirectUri.startsWith("https://oauth-redirect.googleusercontent.com/r/");
    if (!client || responseType !== "code" || (!client.redirectUris.includes(redirectUri) && !relayRedirect) || (codeChallengeMethod && codeChallengeMethod.toUpperCase() !== "S256")) return res.status(400).send("Invalid OAuth authorization request");
    const code = randomUUID(); oauthCodes.set(code, { clientId, redirectUri, codeChallenge, scope, resource, expires: Date.now() + 300000 });
    const target = new URL(redirectUri); target.searchParams.set("code", code); target.searchParams.set("iss", issuer(req)); if (state) target.searchParams.set("state", state);
  return res.redirect(target.toString());
});
app.post("/oauth/token", async (req, res) => {
  const auth = req.headers.authorization?.startsWith("Basic ") ? Buffer.from(req.headers.authorization.slice(6), "base64").toString().split(":") : [];
  const clientId = req.body?.client_id || auth[0]; const clientSecret = req.body?.client_secret || auth[1]; const client = oauthClients.get(clientId);
    const relayClient = client?.redirectUris?.some(uri => typeof uri === "string" && uri.startsWith("https://oauth-redirect.googleusercontent.com/r/"));
    console.log(`[oauth-token] client=${clientId} relay=${relayClient} grant=${req.body?.grant_type} hasSecret=${Boolean(clientSecret)} hasCode=${Boolean(req.body?.code)}`);
    if (!client || (!relayClient && client.clientSecret && client.clientSecret !== clientSecret)) return res.status(401).json({ error: "invalid_client" });
    const record = oauthCodes.get(req.body?.code); if (!record || record.clientId !== clientId || (!relayClient && record.redirectUri !== req.body?.redirect_uri) || record.expires < Date.now()) return res.status(400).json({ error: "invalid_grant" });
  if (record.codeChallenge && createHash("sha256").update(req.body?.code_verifier || "").digest("base64url") !== record.codeChallenge) return res.status(400).json({ error: "invalid_grant" });
  oauthCodes.delete(req.body.code); const accessToken = randomUUID() + randomUUID(); oauthTokens.set(accessToken, Date.now() + 3600000);
  await persistTokens();
  return res.json({ access_token: accessToken, token_type: "Bearer", expires_in: 3600 });
});
  app.use("/mcp", (req, res, next) => {
  if (!AUTH_TOKEN) return next();
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token === AUTH_TOKEN || (oauthTokens.has(token) && oauthTokens.get(token) > Date.now())) return next();
    const base = issuer(req); res.set("WWW-Authenticate", `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`);
    return res.status(401).json({ error: "Unauthorized", message: "Bearer access token required" });
});
app.post("/mcp", async (req, res) => {
  if (req.body?.method) console.log(`[mcp] method=${req.body.method} tool=${req.body.params?.name || ""}`);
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
app.get("/ui/dashboard.html", (_req, res) => res.type("html").send(UI_HTML));
app.delete("/mcp", async (req, res) => { const id = req.headers["mcp-session-id"]; if (!id || !sessions.has(id)) return res.status(404).end(); return sessions.get(id).transport.handleRequest(req, res); });
const port = Number(process.env.PORT || 8787);
app.listen(port, () => console.log(`gemini-intelligent-ui MCP server listening on http://localhost:${port}/mcp`));
