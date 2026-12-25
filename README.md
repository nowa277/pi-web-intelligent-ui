# Gemini Intelligent UI

A deployable Gemini Connected App built on MCP Apps UI resources and an A2UI-style declarative component model. It provides a high-end conversational workbench with cards, tables, charts, forms and safe action buttons.

## What it does

The MCP server exposes `show_intelligent_dashboard`, `refresh_dashboard` and `confirm_action`. The first tool returns structured UI data and links to a sandboxed `ui://gemini-intelligent-ui/dashboard.html` resource. The resource renders the dashboard without executing model-provided HTML or JavaScript. Buttons call app-only MCP tools through the host bridge, so interactions remain auditable and explicit.

The UI schema is deliberately small and declarative. Components are `card`, `table`, `chart`, `form` and `actions`. You can replace `makeDashboard()` with real data from your API, database or agent workflow while retaining the same secure renderer.

## Run locally

```bash
npm install
npm start
```

The MCP endpoint is `http://localhost:8787/mcp`. Gemini Connected Apps requires a reachable HTTPS endpoint, so use a trusted reverse proxy or tunnel during development. The health check is `GET /health`.

## Container deployment

Copy `.env.example` to `.env`, set a long random `MCP_ACCESS_TOKEN`, and set exact browser origins in `ALLOWED_ORIGINS`. The bearer token is intended for personal Gemini Developer Mode testing. A production multi-user deployment should put OAuth 2.1 at the HTTPS gateway.

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:8787/health
```

Expose the service through an existing HTTPS reverse proxy and use its public `/mcp` URL in Gemini. The repository includes a health check and `deploy.ps1` for a host with Docker Compose. No public VPS, Cloud Run project, tunnel, or domain credentials were available in the execution environment, so this checkout does not claim a public deployment.

## Connect to Gemini

In Gemini Web, open Connected Apps or Gemini Apps Developer Mode and add the HTTPS MCP endpoint. The account and region eligibility rules are controlled by Google. Once connected, ask Gemini in English to “show the Intelligent UI dashboard” or ask for a visual workflow. The client must support MCP Apps UI resources to render the embedded interface. Clients without UI support still receive the tool's text and structured JSON fallback.

For production, terminate TLS at a reverse proxy, add OAuth 2.1 or another authenticated gateway, restrict CORS to the Gemini host, and keep the MCP server behind access controls. Do not put provider API keys in the HTML resource. This starter does not call a model itself because Gemini supplies the model and conversation context. Your business API credentials belong on the server side.

## A2UI direction

The returned `a2ui.surface` object is an A2UI-style declarative surface. This project does not bundle the official A2UI renderer. The MCP Apps resource contains a fixed allow-list renderer for `card`, `table`, `chart`, `form` and `actions`, and ignores unknown component types. Do not accept arbitrary component names or executable code from model output.

## Tests

```bash
npm test
npm run check
```

## License

MIT
