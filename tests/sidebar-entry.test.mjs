import test from "node:test";
import assert from "node:assert/strict";
import { headerIconButton } from "../src/renderer/adapter.js";

// A tiny tree with document order, enough for headerIconButton's checks.
function tree() {
  const order = [];
  const node = (tag, { text = "", children = [] } = {}) => {
    const el = { tag, text, children, parentElement: null };
    for (const child of children) child.parentElement = el;
    el.contains = (other) => {
      for (let current = other; current; current = current.parentElement) if (current === el) return true;
      return false;
    };
    el.querySelector = (selector) => {
      const walk = (current) => {
        for (const child of current.children) {
          if ((selector === "svg" && child.tag === "svg") || (selector === "[data-sidebar-nav-list]" && child.tag === "list")) return child;
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(el);
    };
    Object.defineProperty(el, "textContent", { get: () => el.text + el.children.map((child) => child.textContent).join("") });
    el.compareDocumentPosition = (other) => (order.indexOf(other) < order.indexOf(el) ? 2 : 4);
    return el;
  };
  const icon = () => node("button", { children: [node("svg")] });
  const header = [icon(), icon(), icon()];
  const lone = icon();
  const row = node("button", { text: "Project", children: [node("svg")] });
  const list = node("list", { children: [row] });
  const sidebar = node("nav", { children: [node("div", { children: [lone] }), node("div", { children: header }), list] });
  const visit = (el) => { order.push(el); el.children.forEach(visit); };
  visit(sidebar);
  return { sidebar, header, lone, row };
}

test("the entry falls back to the header icon row when the search label is unknown", () => {
  const { sidebar, header, lone, row } = tree();
  assert.equal(headerIconButton(sidebar, [lone, ...header, row]), header.at(-1));
});

test("no header row and no navigation list means no fallback", () => {
  const { sidebar, lone, row } = tree();
  assert.equal(headerIconButton(sidebar, [lone, row]), null);
  assert.equal(headerIconButton(null, []), null);
});
