import assert from "node:assert/strict";
import test from "node:test";
import { dialogOpen, threadRowId, threadRowSelector } from "../src/renderer/adapter.js";

function row(attributes) {
  return { getAttribute: (name) => attributes[name] ?? null };
}

test("local Codex thread rows keep their native thread id", () => {
  assert.equal(
    threadRowId(row({ "data-app-action-sidebar-thread-id": "local:01a0" })),
    "local:01a0",
  );
});

test("ChatGPT project conversations from Codex 26.1209 get a namespaced id", () => {
  assert.equal(
    threadRowId(row({ "data-sidebar-archive-chatgpt-id": "6a0b1fdb-8088" })),
    "chatgpt:6a0b1fdb-8088",
  );
});

test("rows without a usable id are skipped", () => {
  assert.equal(threadRowId(row({})), null);
  assert.equal(
    threadRowId(row({ "data-sidebar-archive-chatgpt-id": "x".repeat(513) })),
    null,
  );
});

test("the row selector covers both native thread rows and ChatGPT conversation groups", () => {
  assert.match(threadRowSelector, /\[data-app-action-sidebar-thread-row\]/);
  assert.match(
    threadRowSelector,
    /\[data-sidebar-archive-chatgpt-id\]\[role="group"\]/,
  );
});

test("only rendered dialogs count as open; a 0x0 host of an open card still counts", () => {
  const closed = { checkVisibility: () => false, getClientRects: () => [] };
  const openHost = { checkVisibility: () => true, getBoundingClientRect: () => ({ width: 0, height: 0 }) };
  assert.equal(dialogOpen(closed), false);
  assert.equal(dialogOpen(openHost), true);
  assert.equal(dialogOpen({ getClientRects: () => [{}] }), true);
  assert.equal(dialogOpen({ getClientRects: () => [] }), false);
});

test("native navigation clicks are recognised without the removed icon rail", async () => {
  const { nativeNavigationTarget } = await import("../src/renderer/adapter.js");
  globalThis.Element ??= class {};
  const make = (matches, attributes = {}) => Object.assign(Object.create(globalThis.Element.prototype), {
    closest: (selector) => (selector === "[data-coskin-ui]" ? null : matches(selector)),
    getAttribute: (name) => attributes[name] ?? null,
  });
  const destination = make((selector) => (selector.includes("button[data-sidebar-destination]") ? "destination" : null));
  assert.equal(nativeNavigationTarget(destination), "destination");
  const newThread = make((selector) => (selector === "button" ? newThreadButton : null));
  const newThreadButton = { getAttribute: (name) => (name === "aria-label" ? "새 채팅" : null) };
  assert.equal(nativeNavigationTarget(newThread, ["새 채팅"]), newThreadButton);
  const pin = make((selector) => (selector === "button" ? { getAttribute: () => "고정" } : null));
  assert.equal(nativeNavigationTarget(pin, ["새 채팅"]), null);
});
