import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  GuestScripting,
  fillGuestProgram,
  guestBridgeSource,
  guestPaintResult,
  guestProgramTemplate,
  mcpGuestTemplate,
  mcpSandboxURL,
} from "../src/renderer/guest-bridge.js";
import { mcpGuestPaintProgram } from "../src/renderer/mcp-guest-paint.js";

const owner = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const painted = { paintedDocuments: 1, opaqueSurfaces: 0 };
const pageGlobals = { URL, Object, Promise, String, RegExp, Array };

// One window shared by two JavaScript worlds: the page world sees the webview's
// Electron methods, CoSkin's isolated world sees only the element's DOM.
function worlds(url = "codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com/index.html") {
  const window = new EventTarget();
  const posted = [];
  window.postMessage = (data) => {
    posted.push(structuredClone(data));
    queueMicrotask(() => window.dispatchEvent(Object.assign(new Event("message"), { data: structuredClone(data), source: window })));
  };
  const attributes = new Map();
  const executed = [];
  const element = {
    hasAttribute: (name) => attributes.has(name),
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
  };
  const pageView = { ...element, getURL: () => url, executeJavaScript: async (program) => (executed.push(program), painted) };
  const document = { querySelectorAll: () => [pageView] };
  const install = (source = guestBridgeSource(), globals = pageGlobals) => vm.runInNewContext(source, { window, document, ...globals });
  return { window, isolatedView: element, pageView, executed, document, posted, install };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("the isolated renderer paints through the page helper with the fixed program only", async () => {
  const w = worlds();
  w.install();
  const scripting = new GuestScripting(w.window);
  assert.equal(scripting.direct(w.isolatedView), false);
  assert.deepEqual(await scripting.paint(w.isolatedView, owner, true), painted);
  assert.deepEqual(w.executed, [mcpGuestPaintProgram(owner, true)]);
  assert.match(w.isolatedView.getAttribute("data-coskin-guest"), /^[0-9a-f-]{36}$/);
  const request = w.posted.find((message) => message.type === "coskin-guest-request-2");
  assert.deepEqual(Object.keys(request).sort(), ["action", "active", "guest", "id", "owner", "type"], "a request carries data, never program text");
  w.install();
  await scripting.paint(w.isolatedView, owner, false);
  assert.deepEqual(w.executed, [mcpGuestPaintProgram(owner, true), mcpGuestPaintProgram(owner, false)], "a second install does not add a second handler");
  scripting.dispose();
});

test("page scripts cannot make the helper run their own program", async () => {
  const w = worlds();
  w.install();
  const scripting = new GuestScripting(w.window);
  await scripting.paint(w.isolatedView, owner, true);
  const guest = w.isolatedView.getAttribute("data-coskin-guest");
  w.executed.length = 0;
  const replies = [];
  w.window.addEventListener("message", (event) => event.data.type === "coskin-guest-result-2" && replies.push(event.data));
  const id = () => crypto.randomUUID();
  const forged = [
    { type: "coskin-guest-request", id: id(), guest, program: "evil()" }, // the old helper's format
    { type: "coskin-guest-request-2", id: id(), guest, action: "run", program: "evil()", owner, active: true },
    { type: "coskin-guest-request-2", id: id(), guest, action: "paint", owner: 'x"});evil();({"', active: true },
    { type: "coskin-guest-request-2", id: id(), guest, action: "paint", owner, active: "true" },
    { type: "coskin-guest-request-2", id: id(), guest: "*", action: "paint", owner, active: true },
    { type: "coskin-guest-request-2", id: "not-an-id", guest, action: "paint", owner, active: true },
  ];
  for (const message of forged) w.window.postMessage(message);
  // Extra fields are ignored: the program still comes from the template.
  w.window.postMessage({ type: "coskin-guest-request-2", id: id(), guest, action: "paint", owner, active: true, program: "evil()", template: ["evil()"] });
  await settle();
  assert.deepEqual(w.executed, [mcpGuestPaintProgram(owner, true)]);
  assert.deepEqual(replies.map((reply) => reply.error ?? "ok"), ["BadRequest", "BadRequest", "BadRequest", "BadRequest", "ok"]);
  scripting.dispose();
});

test("the helper refuses guests outside the MCP sandbox and the renderer times out without a helper", async () => {
  const outside = worlds("https://example.com/");
  outside.install();
  const scripting = new GuestScripting(outside.window);
  await assert.rejects(scripting.paint(outside.isolatedView, owner, true), { name: "NotAllowed" });
  assert.deepEqual(outside.executed, []);
  scripting.dispose();

  const missing = worlds();
  const waiting = new GuestScripting(missing.window, 20);
  await assert.rejects(waiting.paint(missing.isolatedView, owner, true), { name: "TimeoutError" });
  waiting.dispose();
});

test("replies are bounded diagnostics and a navigated guest drops its waiting request", async () => {
  const w = worlds();
  w.install();
  const scripting = new GuestScripting(w.window);
  w.pageView.executeJavaScript = async () => ({ paintedDocuments: "1", opaqueSurfaces: 0, extra: "x" });
  await assert.rejects(scripting.paint(w.isolatedView, owner, true), { name: "InvalidResult" });
  for (const value of [null, 7, { paintedDocuments: -1, opaqueSurfaces: 0 }, { paintedDocuments: 1.5, opaqueSurfaces: 0 }, { paintedDocuments: 1, opaqueSurfaces: 2e6 }])
    assert.throws(() => guestPaintResult(value), { name: "InvalidResult" });
  assert.deepEqual(guestPaintResult({ paintedDocuments: 2, opaqueSurfaces: 1, extra: true }), { paintedDocuments: 2, opaqueSurfaces: 1 });

  let finish;
  w.pageView.executeJavaScript = () => new Promise((resolve) => (finish = resolve));
  const stale = scripting.paint(w.isolatedView, owner, true);
  await settle();
  scripting.cancel(w.isolatedView);
  await assert.rejects(stale, { name: "StaleGuest" });
  finish(painted);
  await settle();
  assert.equal(scripting.pending.size, 0, "the late reply for the old document is ignored");
  scripting.dispose();
});

test("main-world renderers paint the webview directly and URL checks match the sandbox rule", async () => {
  const w = worlds();
  const scripting = new GuestScripting(w.window);
  assert.equal(scripting.direct(w.pageView), true);
  assert.deepEqual(await scripting.paint(w.pageView, owner, true), painted);
  assert.deepEqual(w.executed, [mcpGuestPaintProgram(owner, true)]);
  const foreign = worlds("https://example.com/");
  await assert.rejects(new GuestScripting(foreign.window).paint(foreign.pageView, owner, true), { name: "NotAllowed" });
  assert.deepEqual(foreign.executed, []);
  await assert.rejects(scripting.paint(w.pageView, "not-a-uuid", true), TypeError);
  assert.equal(scripting.sandboxView(w.pageView), true);
  assert.equal(scripting.sandboxView({ getAttribute: () => "codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com/" }), true);
  assert.equal(scripting.sandboxView({ getURL: () => { throw Error("not ready"); } }), false);
  for (const url of ["codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com:8080/", "codex-sandbox://user@mcp-app-0a1b.web-sandbox.oaiusercontent.com/", "codex-sandbox://mcp-app-zz.web-sandbox.oaiusercontent.com/", "https://mcp-app-0a1b.web-sandbox.oaiusercontent.com/"])
    assert.equal(mcpSandboxURL(url), false, url);
  scripting.dispose();
});

test("the paint template reproduces the program builder exactly and refuses ambiguous builders", () => {
  const template = mcpGuestTemplate();
  for (const active of [true, false]) {
    const id = crypto.randomUUID();
    assert.equal(fillGuestProgram(template, id, active), mcpGuestPaintProgram(id, active));
  }
  // The lead's standalone-bundle wrapper shape is split the same way.
  const wrapped = (id, active) => `(()=>{var a=true;\nreturn p.paint(${JSON.stringify({ owner: id, active, reading: { x: false } })})})()`;
  assert.equal(fillGuestProgram(guestProgramTemplate(wrapped), owner, false), wrapped(owner, false));
  assert.throws(() => guestProgramTemplate((id) => `f(${JSON.stringify(id)})`), /active flag/);
  assert.throws(() => guestProgramTemplate((id, active) => `f(${active})`), /single owner/);
  assert.throws(() => guestProgramTemplate((id, active) => `f(${JSON.stringify(id)},${JSON.stringify(id)},${active})`), /single owner/);
  assert.throws(() => fillGuestProgram(template, 'x"+evil()+"', true), TypeError);
  assert.throws(() => fillGuestProgram(template, owner, "true"), TypeError);
  // The host refuses a helper source of 64 KiB or more.
  assert.ok(guestBridgeSource().length < 64 * 1024);
});

test("the page helper source runs in a bare world without bundler helpers", async () => {
  const { build } = await import("esbuild");
  const bundle = await build({ entryPoints: ["src/renderer/guest-bridge.js"], bundle: true, write: false, format: "iife",
    globalName: "bridge", keepNames: true, minify: true, platform: "browser" });
  const exported = vm.runInNewContext(bundle.outputFiles[0].text + ";bridge", { URL, Object, crypto, setTimeout, clearTimeout });
  const w = worlds();
  // Only what a page world has: no __name or other bundle-scope helpers.
  w.install(exported.guestBridgeSource(), pageGlobals);
  const scripting = new GuestScripting(w.window);
  assert.deepEqual(await scripting.paint(w.isolatedView, owner, true), painted);
  assert.equal(w.executed[0], exported.fillGuestProgram(exported.mcpGuestTemplate(), owner, true));
  scripting.dispose();
});
