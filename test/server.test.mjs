import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { makeDashboard, UI_URI } from "../server/ui-schema.mjs";
import { createApp, UI_HTML } from "../server/index.mjs";

function parseSseJson(text) {
  const dataLines = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  assert.ok(dataLines.length > 0, `Expected SSE data line, got: ${text}`);
  return JSON.parse(dataLines[dataLines.length - 1]);
}

test("dashboard includes requested high-end components", () => {
  const ui = makeDashboard({ title: "Demo" });
  assert.equal(ui.title, "Demo");
  assert.deepEqual(
    ui.components.map((x) => x.type),
    ["card", "table", "chart", "form", "actions"]
  );
  const actions = ui.components.find((x) => x.type === "actions").actions;
  assert.equal(actions[0].requiresConfirmation, false);
  assert.equal(actions[1].requiresConfirmation, true);
});

test("dashboard text is bounded", () => {
  const ui = makeDashboard({ body: "x".repeat(5000) });
  assert.ok(ui.components[0].body.length <= 2000);
});

test("bundled UI HTML embeds official MCP Apps SDK without external script tags", () => {
  assert.ok(UI_HTML.includes("window.__MCP_APPS_SDK__="));
  assert.ok(!/<script[^>]+src=/i.test(UI_HTML), "UI HTML must not reference external script src");
  assert.ok(!UI_HTML.includes("/*__MCP_APPS_SDK_INLINE__*/"));
  const scripts = [...UI_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2);
  for (let i = 0; i < scripts.length; i++) {
    new vm.Script(scripts[i], { filename: `inline-${i}.js` });
  }
});

test("end-to-end Streamable HTTP MCP protocol & OAuth 2.1 flow", async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "gemini-ui-test-"));
  const { app, loadOAuthState } = createApp({
    authToken: "test-secret-token",
    stateDir,
    host: "127.0.0.1",
  });
  await loadOAuthState();

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    // 1. Health check
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);

    // 2. OAuth 2.1 DCR + PKCE + refresh_token flow
    const reg = await (
      await fetch(`${base}/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Test Gemini",
          redirect_uris: ["https://oauth-redirect.googleusercontent.com/r/test"],
        }),
      })
    ).json();
    assert.ok(reg.client_id && reg.client_secret);

    const verifier = "verifier-string-1234567890";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set("client_id", reg.client_id);
    authUrl.searchParams.set("redirect_uri", "https://oauth-redirect.googleusercontent.com/r/test");
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("state", "xyz");
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    const authRes = await fetch(authUrl, { redirect: "manual" });
    assert.equal(authRes.status, 302);
    const loc = new URL(authRes.headers.get("location"));
    const code = loc.searchParams.get("code");
    assert.ok(code);
    assert.equal(loc.searchParams.get("iss"), base);

    const tokRes = await (
      await fetch(`${base}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: reg.client_id,
          client_secret: reg.client_secret,
          redirect_uri: "https://oauth-redirect.googleusercontent.com/r/test",
          code_verifier: verifier,
        }).toString(),
      })
    ).json();
    assert.ok(tokRes.access_token && tokRes.refresh_token);

    const refreshed = await (
      await fetch(`${base}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokRes.refresh_token,
          client_id: reg.client_id,
          client_secret: reg.client_secret,
        }).toString(),
      })
    ).json();
    assert.ok(refreshed.access_token);
    assert.equal(refreshed.refresh_token, tokRes.refresh_token);

    // 3. Full MCP Streamable HTTP session using OAuth access token
    async function rpc(body, sid) {
      const headers = {
        Authorization: `Bearer ${refreshed.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (sid) headers["Mcp-Session-Id"] = sid;
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, headers: res.headers, text: await res.text() };
    }

    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {
          extensions: {
            "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
          },
        },
        clientInfo: { name: "test-host", version: "1.0.0" },
      },
    });
    assert.equal(init.status, 200);
    const sid = init.headers.get("mcp-session-id");
    assert.ok(sid);
    const initJson = parseSseJson(init.text);
    assert.ok(initJson.result.instructions);

    const notif = await rpc({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, sid);
    assert.equal(notif.status, 202);

    const toolsRes = parseSseJson(
      (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, sid)).text
    );
    const showTool = toolsRes.result.tools.find((t) => t.name === "show_intelligent_dashboard");
    assert.ok(showTool);
    assert.equal(showTool._meta?.ui?.resourceUri, UI_URI);
    assert.equal(showTool._meta?.["ui/resourceUri"], UI_URI);
    assert.equal(showTool.annotations?.readOnlyHint, true);

    const confirmTool = toolsRes.result.tools.find((t) => t.name === "confirm_action");
    assert.equal(confirmTool.annotations?.destructiveHint, true);

    const resourcesRes = parseSseJson(
      (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} }, sid)).text
    );
    assert.equal(resourcesRes.result.resources[0].uri, UI_URI);
    assert.equal(resourcesRes.result.resources[0].mimeType, "text/html;profile=mcp-app");

    const readRes = parseSseJson(
      (await rpc({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: UI_URI } }, sid)).text
    );
    assert.equal(readRes.result.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(readRes.result.contents[0].text.includes("window.__MCP_APPS_SDK__="));

    const callRes = parseSseJson(
      (
        await rpc(
          {
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "show_intelligent_dashboard", arguments: { title: "E2E Panel" } },
          },
          sid
        )
      ).text
    );
    assert.equal(callRes.result.content.length, 1);
    assert.equal(callRes.result.content[0].type, "text");
    const parsedText = JSON.parse(callRes.result.content[0].text);
    assert.equal(parsedText.title, "E2E Panel");
    assert.equal(callRes.result.structuredContent.title, "E2E Panel");

    const refreshRes = parseSseJson(
      (
        await rpc(
          {
            jsonrpc: "2.0",
            id: 6,
            method: "tools/call",
            params: { name: "refresh_dashboard", arguments: { reason: "Reload" } },
          },
          sid
        )
      ).text
    );
    assert.equal(refreshRes.result.structuredContent.title, "刷新后的 Intelligent UI");

    const confirmRes = parseSseJson(
      (
        await rpc(
          {
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: { name: "confirm_action", arguments: { goal: "发布", priority: "高" } },
          },
          sid
        )
      ).text
    );
    assert.equal(confirmRes.result.structuredContent.title, "操作已确认");
  } finally {
    server.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
