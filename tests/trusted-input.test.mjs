import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { workspaceBundle } from "./workspace-bundle.mjs";
import { GUARDED_INPUT, guardTrustedInput, internalClick } from "../src/renderer/trusted-input.js";

// A node that records listeners; dispatch() runs the capture listeners of the
// given roots first, then the target's own listeners, like a browser would.
class Node {
  constructor(tag = "div") {
    this.tag = tag;
    this.listeners = [];
    this.attributes = {};
    this.children = [];
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.hidden = false;
  }
  addEventListener(type, listener, options) {
    this.listeners.push({ type, listener, capture: options === true || !!options?.capture });
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  append(...children) {
    this.children.push(...children);
  }
  remove() {}
  get lastElementChild() {
    return this.children.at(-1);
  }
  querySelector() {
    return null;
  }
  attachShadow(options) {
    this.shadowMode = options.mode;
    this.shadow = new Node("#shadow");
    return this.shadow;
  }
}
function event(type, target, isTrusted) {
  return {
    type,
    isTrusted,
    stopped: false,
    prevented: false,
    composedPath: () => [target],
    stopImmediatePropagation() {
      this.stopped = true;
    },
    preventDefault() {
      this.prevented = true;
    },
  };
}
/** Runs root capture listeners, then the target's handlers unless stopped. */
function dispatch(roots, target, value) {
  for (const root of roots)
    for (const entry of root.listeners.filter((entry) => entry.capture && entry.type === value.type)) {
      entry.listener(value);
      if (value.stopped) return value;
    }
  for (const entry of target.listeners.filter((entry) => !entry.capture && entry.type === value.type)) entry.listener(value);
  return value;
}

test("a guarded root lets user input through and drops synthetic input before CoSkin handlers", () => {
  const root = new Node("#shadow");
  const button = new Node("button");
  let deletes = 0;
  button.addEventListener("click", () => deletes++);
  guardTrustedInput(root);
  for (const type of ["click", "keydown", "input", "change", "submit", "drop", "pointerdown"])
    assert.ok(GUARDED_INPUT.includes(type), type);
  assert.equal(dispatch([root], button, event("click", button, true)).stopped, false);
  assert.equal(deletes, 1);
  const forged = dispatch([root], button, event("click", button, false));
  assert.equal(forged.stopped && forged.prevented, true);
  assert.equal(deletes, 1, "a page script's click does not reach the delete handler");
  assert.equal(dispatch([root], button, event("keydown", button, false)).stopped, true);
});

test("only CoSkin's own click on its file input passes, and only during that click", () => {
  const root = new Node("#shadow");
  guardTrustedInput(root);
  const picker = new Node("input");
  const other = new Node("button");
  const seen = [];
  picker.click = () => {
    seen.push(dispatch([root], picker, event("click", picker, false)).stopped);
    // A page listener running inside that dispatch cannot borrow it.
    seen.push(dispatch([root], other, event("click", other, false)).stopped);
  };
  internalClick(picker);
  assert.deepEqual(seen, [false, true]);
  assert.equal(dispatch([root], picker, event("click", picker, false)).stopped, true, "the allowance ends with the click");
});

test("the panel and its mode toolbars use closed, guarded shadow roots", async () => {
  const compiled = await build({
    stdin: { contents: 'export {Panel} from "./src/renderer/panel.js";', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    plugins: [workspaceBundle()],
  });
  const { Panel } = await import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].text).toString("base64"));
  const created = [];
  const saved = {};
  for (const name of ["document", "CSSStyleSheet", "getComputedStyle"]) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  globalThis.document = Object.assign(new Node("#document"), {
    body: new Node("body"),
    documentElement: Object.assign(new Node("html"), { lang: "en" }),
    createElement(tag) {
      const node = new Node(tag);
      created.push(node);
      return node;
    },
    createElementNS(_, tag) {
      return this.createElement(tag);
    },
  });
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.CSSStyleSheet = class {
    cssRules = [];
    replaceSync() {
      this.cssRules = [1];
    }
  };
  try {
    const panel = new Panel(/** @type {any} */ ({ adapter: {}, summary: {} }));
    const shadowHosts = created.filter((node) => node.shadowMode);
    assert.equal(shadowHosts.length, 3, "panel, editing toolbar and preview toolbar");
    for (const host of shadowHosts) {
      assert.equal(host.shadowMode, "closed");
      assert.ok(host.shadow.listeners.some((entry) => entry.capture && entry.type === "click"));
    }
    assert.ok(panel.entry.listeners.some((entry) => entry.capture && entry.type === "click"), "the sidebar entry is guarded too");
    panel.contextAbort.abort();
  } finally {
    for (const [name, descriptor] of Object.entries(saved))
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
  }
});
