import vm from "node:vm";
import { build } from "esbuild";
import { workspaceBundle } from "./workspace-bundle.mjs";

const compiled = await build({
  stdin: {
    contents:
      'export {Decoration} from "./src/renderer/layers.js"; export {discoverPaintSources} from "./src/renderer/adapter-paint.js"; export {discoverMessageSurfaces} from "./src/renderer/component-discovery.js"; export {PaintSnapshot,PaintDiscoverySession,compatibilityMutationNeedsDiscovery} from "./src/renderer/surface-discovery.js"; export {defaultCompatibility} from "./src/renderer/app-compatibility.js";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  plugins: [workspaceBundle()],
});

const kebab = (value) =>
  value.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
function style() {
  const values = new Map();
  return new Proxy(
    {
      getPropertyValue: (key) => values.get(key)?.value || "",
      getPropertyPriority: (key) => values.get(key)?.priority || "",
      setProperty(key, value, priority = "") {
        values.set(key, { value: String(value), priority });
      },
      removeProperty: (key) => values.delete(key),
      clear: () => values.clear(),
    },
    {
      get: (target, key) =>
        key in target ? target[key] : values.get(kebab(key))?.value || "",
      set(_target, key, value) {
        values.set(kebab(key), { value: String(value), priority: "" });
        return true;
      },
    },
  );
}

// A selector subset shared by the fixture's query/closest/matches operations.
// It models tags, attributes, classes and parent/descendant combinators rather
// than preselecting whatever the implementation asks for.
function simpleMatch(element, selector) {
  const parts = [
    ...selector.matchAll(
      /\[([\w-]+)(?:(=|\^=|~=)"([^"]*)")?\]|([.#])([\w-]+)|^([\w-]+)/g,
    ),
  ];
  if (!parts.length || parts.map((part) => part[0]).join("") !== selector)
    return false;
  return parts.every(([, attribute, operator, value, kind, name, tag]) => {
    if (tag) return element.tagName.toLowerCase() === tag;
    if (kind === ".") return element.className.split(/\s+/).includes(name);
    if (kind === "#") return element.getAttribute("id") === name;
    const actual = element.getAttribute(attribute);
    return (
      actual !== null &&
      (!operator ||
        (operator === "="
          ? actual === value
          : operator === "^="
            ? actual.startsWith(value)
            : actual.split(/\s+/).includes(value)))
    );
  });
}
function match(element, selector) {
  return selector.split(",").some((value) => {
    const tokens = value
      .trim()
      .replace(/\s*>\s*/g, " > ")
      .split(/\s+/);
    const at = (node, index) => {
      if (!node || !simpleMatch(node, tokens[index])) return false;
      if (!index) return true;
      if (tokens[index - 1] === ">") return at(node.parentElement, index - 2);
      for (
        let parent = node.parentElement;
        parent;
        parent = parent.parentElement
      )
        if (at(parent, index - 1)) return true;
      return false;
    };
    return at(element, tokens.length - 1);
  });
}
const all = (element) =>
  element.children.flatMap((child) => [child, ...all(child)]);

export function fixture() {
  class Element {
    constructor(tag = "div", attributes = {}, computed = {}, rect = {}) {
      this.tagName = tag.toUpperCase();
      this.attributes = { ...attributes };
      this.dataset = {};
      this.children = [];
      this.style = style();
      this.isConnected = true;
      this.ownerDocument = document;
      this.content = "";
      this.computed = {
        position: "static",
        pointerEvents: "auto",
        backgroundImage: "none",
        backgroundColor: "transparent",
        borderRadius: "0px",
        overflowX: "visible",
        overflowY: "visible",
        ...computed,
      };
      this.rect = { x: 365, y: 809, width: 678.125, height: 114, ...rect };
    }
    get className() {
      return this.attributes.class || "";
    }
    getAttribute(key) {
      const data =
        key.startsWith("data-") &&
        key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      return (
        this.attributes[key] ??
        (data in this.dataset ? String(this.dataset[data]) : null)
      );
    }
    setAttribute(key, value) {
      this.attributes[key] = String(value);
    }
    removeAttribute(key) {
      if (key === "style") this.style.clear();
      else delete this.attributes[key];
    }
    append(...children) {
      for (const child of children) {
        child.parentElement = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
      }
    }
    prepend(child) {
      this.append(child);
      this.children.unshift(this.children.pop());
    }
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter(
          (child) => child !== this,
        );
      this.parentElement = null;
      this.isConnected = false;
    }
    contains(el) {
      for (let p = el; p; p = p.parentElement) if (p === this) return true;
      return false;
    }
    matches(selector) {
      return match(this, selector);
    }
    closest(selector) {
      for (let current = this; current; current = current.parentElement)
        if (current.matches(selector)) return current;
      return null;
    }
    querySelectorAll(selector) {
      return all(this).filter((element) => element.matches(selector));
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    get textContent() {
      return (
        this.content + this.children.map((child) => child.textContent).join("")
      );
    }
    set textContent(value) {
      this.content = String(value);
      for (const child of this.children) child.parentElement = null;
      this.children = [];
    }
    getBoundingClientRect() {
      const { x, y, width, height } = this.rect;
      return {
        ...this.rect,
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
      };
    }
  }
  const document = { createElement: (tag) => new Element(tag), hidden: false };
  document.head = new Element("head");
  const root = new Element(
    "div",
    { id: "root" },
    {},
    { x: 0, y: 0, width: 1522, height: 927 },
  );
  document.querySelector = (selector) => root.querySelector(selector);
  document.querySelectorAll = (selector) => root.querySelectorAll(selector);
  const main = new Element(
    "main",
    { "data-app-shell-main-surface": "default" },
    {},
    { y: 44, height: 879 },
  );
  const timeline = new Element("div", {
    "data-app-action-timeline-scroll": "",
    "data-pip-anchor-host": "codex-main-thread",
  });
  const footer = new Element(
    "div",
    { "data-thread-scroll-footer": "true" },
    { position: "absolute", pointerEvents: "none" },
    { y: 777, height: 146 },
  );
  const backdrop = new Element(
    "div",
    {},
    {
      position: "absolute",
      pointerEvents: "none",
      backgroundColor: "rgb(24, 24, 24)",
    },
  );
  const content = new Element("div", { "data-pip-obstacle": "thread-footer" });
  const composer = new Element("div");
  const input = new Element("div", {
    "data-composer-surface-variant": "default",
    "data-composer-layout": "compact",
  });
  const editor = new Element("div", { contenteditable: "true" });
  const send = new Element("button");
  const popover = new Element("div", { popover: "", role: "dialog" });
  const header = new Element(
    "header",
    { "data-app-shell-titlebar": "true" },
    {},
    { x: 0, y: 0, width: 1522, height: 44 },
  );
  root.append(header, main);
  main.append(timeline);
  timeline.append(footer);
  footer.append(backdrop, content);
  content.append(composer);
  composer.append(input, send, popover);
  input.append(editor);
  backdrop.style.setProperty(
    "background-color",
    "rgb(24, 24, 24)",
    "important",
  );
  footer.style.setProperty("background-color", "rgb(24, 24, 24)");
  input.style.setProperty("background-color", "rgb(32, 28, 43)");
  send.style.setProperty("background-color", "white");
  popover.style.setProperty("background-color", "gray");
  const computed = (element, pseudo) =>
    new Proxy(
      pseudo
        ? element.pseudos?.[pseudo] || { content: "none" }
        : element.computed,
      {
        get: (target, key) =>
          (!pseudo && element.style.getPropertyValue(kebab(key))) ||
          target[key] ||
          "",
      },
    );
  const context = vm.createContext({
    module: { exports: {} },
    document,
    getComputedStyle: computed,
    innerWidth: 1522,
    innerHeight: 927,
    setTimeout,
    clearTimeout,
    structuredClone,
  });
  vm.runInContext(compiled.outputFiles[0].text, context);
  const {
    Decoration,
    discoverPaintSources,
    discoverMessageSurfaces,
    PaintSnapshot,
    PaintDiscoverySession,
    defaultCompatibility,
    compatibilityMutationNeedsDiscovery,
  } = context.module.exports;
  const sources = (
    target = "app.background",
    retained = new Map(),
    profile,
    snapshot,
  ) => discoverPaintSources(target, root, retained, profile, snapshot);
  const decorate = (target = "app.background", element = root) =>
    new Decoration(
      {
        target,
        el: element,
        paintSources: (retained) =>
          discoverPaintSources(target, element, retained),
      },
      () => null,
    );
  return {
    root,
    main,
    document,
    discoverMessageSurfaces,
    PaintSnapshot,
    PaintDiscoverySession,
    defaultCompatibility,
    compatibilityMutationNeedsDiscovery,
    timeline,
    footer,
    backdrop,
    content,
    composer,
    input,
    editor,
    send,
    popover,
    header,
    Element,
    sources,
    decorate,
  };
}
