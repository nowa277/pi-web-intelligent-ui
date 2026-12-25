import test from "node:test";
import assert from "node:assert/strict";
import { makeDashboard } from "../server/ui-schema.mjs";
test("dashboard includes requested high-end components",()=>{const ui=makeDashboard({title:"Demo"});assert.equal(ui.title,"Demo");assert.deepEqual(ui.components.map(x=>x.type),["card","table","chart","form","actions"]);});
test("dashboard text is bounded",()=>{const ui=makeDashboard({body:"x".repeat(5000)});assert.ok(ui.components[0].body.length<=2000);});
