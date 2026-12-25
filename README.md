# PI WEB Intelligent UI

A browser and server plugin for [PI WEB](https://github.com/jmfederico/pi-web). It adds Tab-to-accept next-prompt prediction to the composer and a safe structured-message renderer for basic interactive cards, tables, progress panels, and action buttons.

## Features

The plugin observes the active PI WEB composer and requests one short next-step prompt after an idle assistant turn. The suggestion is shown as ghost text and can be accepted with Tab or the right arrow. Escape and any typed character dismiss it. Requests are cancelled when the editor, session, or model changes. The server uses an OpenAI-compatible endpoint and never exposes the API key to the browser.

The plugin also renders the custom transcript message `pi-web.intelligent-ui`. A companion Pi extension provides `/ui <JSON>` for testing or for agent workflows. Supported card kinds are `card`, `table`, `progress`, and `actions`. HTML and JavaScript returned by a model are never inserted into the page.

## Install

Install this package through PI WEB's Packages & plugins settings, or place the package directory in the PI WEB plugin directory used by your installation. The package manifest declares both `browser/pi-web-plugin.js` and `server/server-plugin.js`.

Install the companion Pi extension into `~/.pi/agent/extensions/intelligent-ui-extension.mjs` if you want the `/ui` command and custom-message producer.

## Configure

Set these environment variables on the PI WEB server host before starting PI WEB:

```sh
export PI_WEB_INTELLIGENT_UI_BASE_URL=https://api.openai.com/v1
export PI_WEB_INTELLIGENT_UI_API_KEY=your-key
export PI_WEB_INTELLIGENT_UI_MODEL=gpt-6-luna
export PI_WEB_INTELLIGENT_UI_PROTOCOL=chat
```

For a local or compatible provider, replace the base URL and model. `responses` is also accepted as `PI_WEB_INTELLIGENT_UI_PROTOCOL`. For prediction, use a fast model with no or minimal reasoning. A model such as `gpt-6-luna` is a sensible default. You can use `muse-spark-1.3` with minimal reasoning when prediction quality matters more than latency.

## Structured UI example

```text
/ui {"kind":"actions","title":"验证结果","body":"测试已经完成。","actions":[{"label":"查看失败项","prompt":"列出失败的测试并修复它们"}]}
```

The plugin uses the current PI WEB browser plugin API v5 and the paired server-plugin peer API. It is designed for `jmfederico/pi-web`. Other Pi-Web forks may require changing the manifest or plugin entrypoint.

## Development

```sh
npm test
npm run check
```

## Security boundary

Prediction requests contain recent visible transcript text. The plugin does not send files or tool credentials. Interactive actions become prompts and do not execute commands directly. Keep PI WEB behind trusted access controls because PI WEB plugins run with the permissions granted by the host.
