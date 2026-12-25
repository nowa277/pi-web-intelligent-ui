import test from "node:test";
import assert from "node:assert/strict";
import { contextText, extractText } from "../server/server-plugin.js";
test("bounds and formats prediction context", () => { assert.equal(contextText({ turns: [{ role: "user", content: "hello" }, { role: "assistant", content: "world" }] }), "USER: hello\nASSISTANT: world"); });
test("extracts common provider response shapes", () => { assert.equal(extractText({ choices: [{ message: { content: "next" } }] }), "next"); assert.equal(extractText({ output: [{ content: [{ text: "next" }] }] }), "next"); });
