import { randomUUID, createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import cors from "cors";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { makeDashboard, textResult, UI_URI, safeText } from "./ui-schema.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

async function buildBundledUiHtml() {
  const [template, sdkBundle] = await Promise.all([
    readFile(path.join(ROOT, "../ui/dashboard.html"), "utf8"),
    readFile(
      path.join(ROOT, "../node_modules/@modelcontextprotocol/ext-apps/dist/src/app-with-deps.js"),
      "utf8"
    ),
  ]);

  const exportMatch = sdkBundle.match(/export\s*\{([^}]+)\}\s*;?\s*$/);
  if (!exportMatch) {
    throw new Error("Failed to locate export block in @modelcontextprotocol/ext-apps/dist/src/app-with-deps.js");
  }

  const bindings = {};
  for (const rawEntry of exportMatch[1].split(",")) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const parts = entry.split(/\s+as\s+/);
    const localName = parts[0].trim();
    const exportedName = (parts[1] || parts[0]).trim();
    bindings[exportedName] = localName;
  }

  const needed = [
    "App",
    "applyDocumentTheme",
    "applyHostStyleVariables",
    "applyHostFonts",
    "getDocumentTheme",
  ];
  for (const key of needed) {
    if (!bindings[key]) {
      throw new Error(`Missing expected export ${key} in app-with-deps.js`);
    }
  }

  const returnObj = needed.map((k) => `${k}:${bindings[k]}`).join(",");
  const bodyWithoutExport = sdkBundle.slice(0, exportMatch.index);
  const inlineSdk = `window.__MCP_APPS_SDK__=(function(){\n${bodyWithoutExport}\nreturn {${returnObj}};\n})();`;
  if (inlineSdk.toLowerCase().includes("</script")) {
    throw new Error("Bundled SDK unexpectedly contains closing script tag");
  }
  return template.replace("/*__MCP_APPS_SDK_INLINE__*/", () => inlineSdk);
}

export const UI_HTML = await buildBundledUiHtml();

const GOOGLE_REDIRECT_PREFIXES = [
  "https://oauth-redirect.googleusercontent.com/r/",
  "https://oauth-redirect-sandbox.googleusercontent.com/r/",
  "https://oauth-redirect-test.googleusercontent.com/r/",
  "https://oauth-redirect.googleusercontent.com/a/",
  "https://oauth-redirect-sandbox.googleusercontent.com/a/",
  "https://oauth-redirect-test.googleusercontent.com/a/",
];

function isGoogleRedirectUri(uri) {
  return typeof uri === "string" && GOOGLE_REDIRECT_PREFIXES.some((p) => uri.startsWith(p));
}

export function createApp(options = {}) {
  const AUTH_TOKEN = options.authToken ?? process.env.MCP_ACCESS_TOKEN ?? "";
  const STATE_DIR = options.stateDir ?? process.env.STATE_DIR ?? "/data";
  const STATE_FILE = path.join(STATE_DIR, "oauth-state.json");
  const LEGACY_TOKEN_FILE = path.join(STATE_DIR, "oauth-tokens.json");
  const allowedOrigins = (
    options.allowedOrigins ??
    process.env.ALLOWED_ORIGINS ??
    "https://gemini.google.com,https://g.co"
  )
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

  const sessions = new Map();
  const oauthClients = new Map();
  const oauthCodes = new Map();
  const oauthTokens = new Map();
  const oauthRefreshTokens = new Map();

  async function loadOAuthState() {
    try {
      const saved = JSON.parse(await readFile(STATE_FILE, "utf8"));
      if (saved.clients && typeof saved.clients === "object") {
        for (const [id, client] of Object.entries(saved.clients)) oauthClients.set(id, client);
      }
      if (saved.tokens && typeof saved.tokens === "object") {
        for (const [tok, exp] of Object.entries(saved.tokens)) {
          if (Number(exp) > Date.now()) oauthTokens.set(tok, Number(exp));
        }
      }
      if (saved.refreshTokens && typeof saved.refreshTokens === "object") {
        for (const [rt, rec] of Object.entries(saved.refreshTokens)) {
          if (rec && Number(rec.expires) > Date.now()) oauthRefreshTokens.set(rt, rec);
        }
      }
    } catch {}

    // Backward-compatible import of legacy oauth-tokens.json
    try {
      const legacy = JSON.parse(await readFile(LEGACY_TOKEN_FILE, "utf8"));
      for (const [tok, exp] of Object.entries(legacy)) {
        if (Number(exp) > Date.now() && !oauthTokens.has(tok)) oauthTokens.set(tok, Number(exp));
      }
    } catch {}
  }

  async function persistOAuthState() {
    try {
      await mkdir(STATE_DIR, { recursive: true });
      const payload = {
        clients: Object.fromEntries(oauthClients),
        tokens: Object.fromEntries(oauthTokens),
        refreshTokens: Object.fromEntries(oauthRefreshTokens),
      };
      await writeFile(STATE_FILE, JSON.stringify(payload), { mode: 0o600 });
      await writeFile(LEGACY_TOKEN_FILE, JSON.stringify(Object.fromEntries(oauthTokens)), { mode: 0o600 });
    } catch (error) {
      console.error("[oauth-state] persist failed", error.message);
    }
  }

  function createServer() {
    const server = new McpServer(
      { name: "gemini-intelligent-ui", version: "0.1.0" },
      {
        instructions:
          "Use gemini-intelligent-ui when the user requests an interactive dashboard, workflow metrics, charts, forms, or action buttons rendered via MCP Apps UI resources. Use show_intelligent_dashboard to display the initial interactive panel, refresh_dashboard to reload read-only metrics, and confirm_action only after explicit user confirmation.",
      }
    );

    registerAppResource(
      server,
      "Intelligent UI Dashboard",
      UI_URI,
      {
        description: "Secure declarative dashboard with cards, tables, charts, forms, and action buttons",
        mimeType: RESOURCE_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false,
            csp: {
              resourceDomains: [],
              connectDomains: [],
            },
          },
        },
      },
      async () => {
        console.log(`[mcp-resource-read] uri=${UI_URI} bytes=${Buffer.byteLength(UI_HTML, "utf8")}`);
        return {
          contents: [
            {
              uri: UI_URI,
              mimeType: RESOURCE_MIME_TYPE,
              text: UI_HTML,
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    resourceDomains: [],
                    connectDomains: [],
                  },
                },
              },
            },
          ],
        };
      }
    );

    registerAppTool(
      server,
      "show_intelligent_dashboard",
      {
        title: "Show Intelligent UI dashboard",
        description:
          "Display an interactive dashboard containing a summary card, KPI metrics table, line trend chart, workflow configuration form, and action buttons.",
        inputSchema: {
          title: z.string().optional().describe("Optional dashboard title"),
          body: z.string().optional().describe("Optional summary description for the hero card"),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        _meta: {
          ui: {
            resourceUri: UI_URI,
            visibility: ["model", "app"],
          },
        },
      },
      async ({ title, body }) => textResult(makeDashboard({ title, body }))
    );

    registerAppTool(
      server,
      "refresh_dashboard",
      {
        title: "Refresh dashboard",
        description:
          "Read-only tool that refreshes dashboard KPI metrics and trend series, returning updated declarative UI data.",
        inputSchema: {
          reason: z.string().optional().describe("Optional reason for refreshing dashboard data"),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        _meta: {
          ui: {
            resourceUri: UI_URI,
            visibility: ["model", "app"],
          },
        },
      },
      async ({ reason }) =>
        textResult(
          makeDashboard({
            title: "刷新后的 Intelligent UI",
            body: safeText(reason, "数据已刷新，下面是最新状态。"),
            latency: "365 ms",
            callCount: "13",
            trendValues: [48, 62, 71, 84, 96],
          })
        )
    );

    registerAppTool(
      server,
      "confirm_action",
      {
        title: "Confirm workflow action",
        description:
          "State-changing tool that records an explicit user confirmation for a workflow goal and priority, returning an updated status panel.",
        inputSchema: {
          goal: z.string().optional().describe("Workflow goal confirmed by the user"),
          priority: z.string().optional().describe("Confirmed priority level (高, 中, 低)"),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: {
          ui: {
            resourceUri: UI_URI,
            visibility: ["model", "app"],
          },
        },
      },
      async ({ goal, priority }) =>
        textResult(
          makeDashboard({
            title: "操作已确认",
            body: `已记录确认操作。目标：${safeText(goal, "未指定")}，优先级：${safeText(priority, "高")}。`,
            goal: safeText(goal, "继续优化当前流程"),
            priority: safeText(priority, "高"),
            status: "已确认",
            callCount: "14",
            trendValues: [52, 66, 75, 88, 98],
          })
        )
    );

    return server;
  }

  const app = createMcpExpressApp({ host: options.host ?? process.env.HOST ?? "0.0.0.0" });

  // Parse application/x-www-form-urlencoded for OAuth token exchange
  app.use((req, _res, next) => {
    const contentType = req.headers["content-type"] || "";
    if (
      req.method !== "POST" ||
      !contentType.includes("application/x-www-form-urlencoded") ||
      req.body !== undefined
    ) {
      return next();
    }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      req.body = Object.fromEntries(new URLSearchParams(raw));
      next();
    });
    req.on("error", next);
  });

  app.use((req, _res, next) => {
    const ua = req.headers["user-agent"] || "";
    console.log(`[request] ${req.method} ${req.originalUrl} ua="${ua.slice(0, 80)}"`);
    next();
  });

  app.use(
    cors({
      origin(origin, callback) {
        if (
          !origin ||
          allowedOrigins.includes("*") ||
          allowedOrigins.includes(origin) ||
          /^https:\/\/[a-z0-9-]+\.scf\.usercontent\.goog$/i.test(origin)
        ) {
          return callback(null, true);
        }
        return callback(new Error("Origin not allowed"));
      },
      exposedHeaders: ["Mcp-Session-Id"],
      allowedHeaders: [
        "Content-Type",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Authorization",
        "Accept",
      ],
    })
  );

  app.get("/health", (_req, res) =>
    res.json({ ok: true, name: "gemini-intelligent-ui", version: "0.1.0" })
  );

  function issuer(req) {
    return `${req.get("x-forwarded-proto") || req.protocol}://${req.get("host")}`;
  }

  function oauthMetadata(req) {
    const base = issuer(req);
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      scopes_supported: ["mcp"],
    };
  }

  const protectedResource = (req, res) => {
    const base = issuer(req);
    res.json({
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp"],
    });
  };

  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get("/.well-known/oauth-protected-resource/mcp", protectedResource);
  app.get("/.well-known/oauth-authorization-server", (req, res) => res.json(oauthMetadata(req)));
  app.get("/.well-known/openid-configuration", (req, res) => res.json(oauthMetadata(req)));

  app.post("/oauth/register", async (req, res) => {
    const redirectUris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris : [];
    if (!redirectUris.length) {
      return res
        .status(400)
        .json({ error: "invalid_client_metadata", error_description: "redirect_uris required" });
    }
    const clientId = randomUUID();
    const clientSecret = randomUUID() + randomUUID();
    const clientRecord = {
      clientSecret,
      redirectUris,
      clientName: req.body.client_name || "Gemini",
    };
    oauthClients.set(clientId, clientRecord);
    await persistOAuthState();
    console.log(`[oauth-register] client=${clientId} name=${clientRecord.clientName} redirects=${redirectUris.length}`);
    return res.status(201).json({
      client_id: clientId,
      client_secret: clientSecret,
      client_name: clientRecord.clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "client_secret_post",
    });
  });

  app.get("/oauth/authorize", async (req, res) => {
    const {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: responseType,
      state,
      scope,
      resource,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
    } = req.query;
    console.log(
      `[oauth-authorize] client=${clientId} redirect=${redirectUri} response=${responseType} method=${codeChallengeMethod}`
    );
    let client = oauthClients.get(clientId);
    const relayRedirect = isGoogleRedirectUri(redirectUri);
    if (!client && relayRedirect && typeof clientId === "string" && clientId) {
      client = { clientSecret: null, redirectUris: [redirectUri], clientName: "Gemini relay" };
      oauthClients.set(clientId, client);
      await persistOAuthState();
    }
    if (
      !client ||
      responseType !== "code" ||
      (!client.redirectUris.includes(redirectUri) && !relayRedirect) ||
      (codeChallengeMethod && String(codeChallengeMethod).toUpperCase() !== "S256")
    ) {
      return res.status(400).send("Invalid OAuth authorization request");
    }
    const code = randomUUID();
    oauthCodes.set(code, {
      clientId,
      redirectUri,
      codeChallenge,
      scope,
      resource,
      expires: Date.now() + 300000,
    });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("iss", issuer(req));
    if (state) target.searchParams.set("state", state);
    return res.redirect(target.toString());
  });

  app.post("/oauth/token", async (req, res) => {
    const auth = req.headers.authorization?.startsWith("Basic ")
      ? Buffer.from(req.headers.authorization.slice(6), "base64").toString().split(":")
      : [];
    const clientId = req.body?.client_id || auth[0];
    const clientSecret = req.body?.client_secret || auth[1];
    const grantType = req.body?.grant_type;
    const client = oauthClients.get(clientId);
    const relayClient = client?.redirectUris?.some((uri) => isGoogleRedirectUri(uri));
    console.log(
      `[oauth-token] client=${clientId} relay=${relayClient} grant=${grantType} hasSecret=${Boolean(clientSecret)} hasCode=${Boolean(req.body?.code)} hasRefresh=${Boolean(req.body?.refresh_token)}`
    );

    if (!client || (!relayClient && client.clientSecret && client.clientSecret !== clientSecret)) {
      return res.status(401).json({ error: "invalid_client" });
    }

    if (grantType === "refresh_token") {
      const rt = req.body?.refresh_token;
      const rtRec = oauthRefreshTokens.get(rt);
      if (!rtRec || rtRec.clientId !== clientId || rtRec.expires < Date.now()) {
        return res.status(400).json({ error: "invalid_grant" });
      }
      const accessToken = randomUUID() + randomUUID();
      oauthTokens.set(accessToken, Date.now() + 86400000);
      // Persistent Linking per Google OAuth guide: extend and return same refresh_token without rotation.
      rtRec.expires = Date.now() + 30 * 86400000;
      await persistOAuthState();
      return res.json({
        access_token: accessToken,
        refresh_token: rt,
        token_type: "Bearer",
        expires_in: 86400,
      });
    }

    const record = oauthCodes.get(req.body?.code);
    if (
      !record ||
      record.clientId !== clientId ||
      (!relayClient && record.redirectUri !== req.body?.redirect_uri) ||
      record.expires < Date.now()
    ) {
      return res.status(400).json({ error: "invalid_grant" });
    }
    if (
      record.codeChallenge &&
      createHash("sha256").update(req.body?.code_verifier || "").digest("base64url") !==
        record.codeChallenge
    ) {
      return res.status(400).json({ error: "invalid_grant" });
    }

    oauthCodes.delete(req.body.code);
    const accessToken = randomUUID() + randomUUID();
    const refreshToken = randomUUID() + randomUUID();
    oauthTokens.set(accessToken, Date.now() + 86400000);
    oauthRefreshTokens.set(refreshToken, { clientId, expires: Date.now() + 30 * 86400000 });
    await persistOAuthState();
    return res.json({
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
      expires_in: 86400,
    });
  });

  app.post("/oauth/revoke", async (req, res) => {
    const token = req.body?.token;
    if (token) {
      oauthTokens.delete(token);
      oauthRefreshTokens.delete(token);
      await persistOAuthState();
    }
    return res.status(200).json({ revoked: true });
  });

  app.use("/mcp", (req, res, next) => {
    if (!AUTH_TOKEN) return next();
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (token === AUTH_TOKEN || (oauthTokens.has(token) && oauthTokens.get(token) > Date.now())) {
      return next();
    }
    const base = issuer(req);
    res.set(
      "WWW-Authenticate",
      `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`
    );
    return res.status(401).json({ error: "Unauthorized", message: "Bearer access token required" });
  });

  app.post("/mcp", async (req, res) => {
    const method = req.body?.method || "";
    const sessionId = req.headers["mcp-session-id"];
    if (method === "initialize") {
      console.log(
        `[mcp] method=initialize proto=${req.body?.params?.protocolVersion || ""} client=${JSON.stringify(req.body?.params?.clientInfo || {})} caps=${JSON.stringify(req.body?.params?.capabilities || {})}`
      );
    } else if (method) {
      console.log(
        `[mcp] method=${method} sid=${sessionId ? String(sessionId).slice(0, 8) : "none"} tool=${req.body?.params?.name || ""} uri=${req.body?.params?.uri || ""}`
      );
    }

    if (sessionId && sessions.has(sessionId)) {
      return sessions.get(sessionId).transport.handleRequest(req, res, req.body);
    }
    if (sessionId) {
      return res
        .status(404)
        .json({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
    }
    if (!isInitializeRequest(req.body)) {
      return res
        .status(400)
        .json({ jsonrpc: "2.0", error: { code: -32000, message: "Initialize required" }, id: null });
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => sessions.set(id, { transport }),
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await createServer().connect(transport);
    return transport.handleRequest(req, res, req.body);
  });

  app.get("/mcp", async (req, res) => {
    const id = req.headers["mcp-session-id"];
    if (!id || !sessions.has(id)) return res.status(400).end();
    return sessions.get(id).transport.handleRequest(req, res);
  });

  app.delete("/mcp", async (req, res) => {
    const id = req.headers["mcp-session-id"];
    if (!id || !sessions.has(id)) return res.status(404).end();
    return sessions.get(id).transport.handleRequest(req, res);
  });

  app.get("/ui/dashboard.html", (_req, res) => res.type("html").send(UI_HTML));

  return { app, loadOAuthState };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { app, loadOAuthState } = createApp();
  await loadOAuthState();
  const port = Number(process.env.PORT || 8787);
  app.listen(port, () =>
    console.log(`gemini-intelligent-ui MCP server listening on http://localhost:${port}/mcp`)
  );
}
