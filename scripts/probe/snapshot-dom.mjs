// A small DOM built from a JSON snapshot (profiles/fixtures/<appId>/<version>/dom.json),
// shared by `coskin probe` (scripts/coskin-probe.mjs) and the tests.
// Node: [tag, attributes?, ...children]; strings are text. Attribute keys that
// start with "$" are fixture data: $rect [x, y, width, height], $style (computed
// style values), $pseudo ({"::before": {...}}). The selector engine covers what the adapter and profiles use:
// tag/*, #id, .class, [attr], [attr="v"|^=|*=|~=] (with an optional " i" flag),
// :not(list), descendant and child combinators, selector lists and a leading
// ":scope >" in querySelector(All). Unsupported syntax throws so a profile
// cannot silently pass a test with a selector the fixture does not understand.
import fs from "node:fs";

function parseList(source) {
  const list = [];
  let index = 0;
  const peek = () => source[index];
  const space = () => {
    while (/\s/.test(peek() || "")) index++;
  };
  const ident = () => {
    const match = /^(?:[\w-]|\\.)+/.exec(source.slice(index));
    if (!match) throw Error("selector: identifier expected at " + index + " in " + source);
    index += match[0].length;
    return match[0].replace(/\\(.)/g, "$1");
  };
  const compound = () => {
    const part = { tag: null, id: null, classes: [], attributes: [], not: [] };
    let any = false;
    for (;;) {
      const char = peek();
      if (char === "*") {
        index++;
        any = true;
      } else if (/[a-zA-Z]/.test(char || "") && !any && !part.tag && !part.classes.length && !part.attributes.length && !part.id) {
        part.tag = ident().toLowerCase();
        any = true;
      } else if (char === "#") {
        index++;
        part.id = ident();
        any = true;
      } else if (char === ".") {
        index++;
        part.classes.push(ident());
        any = true;
      } else if (char === "[") {
        index++;
        space();
        const name = ident().toLowerCase();
        space();
        let operator = null,
          value = null;
        const op = /^(=|\^=|\*=|~=|\$=)/.exec(source.slice(index));
        if (op) {
          operator = op[0];
          index += op[0].length;
          space();
          const quote = peek();
          if (quote === '"' || quote === "'") {
            const end = source.indexOf(quote, index + 1);
            value = source.slice(index + 1, end);
            index = end + 1;
          } else value = ident();
          space();
          // Case-insensitive flag: values are compared ignoring case.
          if (/^[iI](?=\s*\])/.test(source.slice(index))) {
            index++;
            space();
            operator += "i";
          }
        }
        if (peek() !== "]") throw Error("selector: ] expected in " + source);
        index++;
        part.attributes.push({ name, operator, value });
        any = true;
      } else if (source.startsWith(":not(", index)) {
        index += 5;
        part.not.push(list_());
        if (peek() !== ")") throw Error("selector: ) expected in " + source);
        index++;
        any = true;
      } else if (/^:(hover|active|focus-visible|focus|disabled)(?![\w-])/.test(source.slice(index))) {
        // Interaction state is never active in a snapshot; :disabled is the attribute.
        const name = /^:([\w-]+)/.exec(source.slice(index))[1];
        index += name.length + 1;
        part.pseudo = name;
        any = true;
      } else if (char === ":") {
        throw Error("selector: unsupported pseudo-class in " + source);
      } else break;
    }
    if (!any) throw Error("selector: compound expected at " + index + " in " + source);
    return part;
  };
  const complex = () => {
    const parts = [{ part: compound(), combinator: null }];
    for (;;) {
      const start = index;
      space();
      const char = peek();
      if (char === undefined || char === "," || char === ")") {
        index = start;
        space();
        return parts;
      }
      let combinator = " ";
      if (char === ">") {
        combinator = ">";
        index++;
        space();
      } else if (char === "+" || char === "~") throw Error("selector: unsupported combinator in " + source);
      parts.push({ part: compound(), combinator });
    }
  };
  function list_() {
    const result = [];
    space();
    result.push(complex());
    while (peek() === ",") {
      index++;
      space();
      result.push(complex());
    }
    return result;
  }
  list.push(...list_());
  if (index !== source.length) throw Error("selector: unexpected input at " + index + " in " + source);
  return list;
}

const parsed = new Map();
function selectorList(source) {
  let value = parsed.get(source);
  if (!value) parsed.set(source, (value = parseList(source.trim())));
  return value;
}

function matchesCompound(element, part) {
  if (part.tag && element.localName !== part.tag) return false;
  if (part.id && element.getAttribute("id") !== part.id) return false;
  const tokens = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  if (part.classes.some((name) => !tokens.includes(name))) return false;
  for (const { name, operator, value } of part.attributes) {
    let actual = element.getAttribute(name);
    if (actual === null) return false;
    if (!operator) continue;
    let expected = value;
    if (operator.endsWith("i")) {
      actual = actual.toLowerCase();
      expected = value.toLowerCase();
    }
    if (operator === "=i" && actual !== expected) return false;
    if (operator === "=i") continue;
    if (operator === "=" && actual !== value) return false;
    if (operator === "^=" && !actual.startsWith(value)) return false;
    if (operator === "$=" && !actual.endsWith(value)) return false;
    if (operator === "*=" && !actual.includes(value)) return false;
    if (operator === "~=" && !actual.split(/\s+/).includes(value)) return false;
  }
  if (part.pseudo) return part.pseudo === "disabled" && element.hasAttribute("disabled");
  return !part.not.some((list) => matchesList(element, list));
}
function matchesComplex(element, parts, index = parts.length - 1) {
  if (!element || !matchesCompound(element, parts[index].part)) return false;
  if (!index) return true;
  const combinator = parts[index].combinator;
  if (combinator === ">") return matchesComplex(element.parentElement, parts, index - 1);
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    if (matchesComplex(parent, parts, index - 1)) return true;
  return false;
}
function matchesList(element, list) {
  return list.some((parts) => matchesComplex(element, parts));
}

class Style {
  constructor() {
    this.values = new Map();
  }
  getPropertyValue(key) {
    return this.values.get(key)?.value || "";
  }
  getPropertyPriority(key) {
    return this.values.get(key)?.priority || "";
  }
  setProperty(key, value, priority = "") {
    this.values.set(key, { value: String(value), priority });
  }
  removeProperty(key) {
    this.values.delete(key);
  }
}
const styled = (style) =>
  new Proxy(style, {
    get: (target, key) =>
      key in target ? (typeof target[key] === "function" ? target[key].bind(target) : target[key]) : target.getPropertyValue(String(key).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())),
    set: (target, key, value) => {
      target.setProperty(String(key).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), value);
      return true;
    },
  });

export class FakeElement {
  constructor(document, tag, attributes = {}) {
    this.ownerDocument = document;
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this.text = "";
    this.rect = [0, 0, 0, 0];
    this.computed = {};
    this.style = styled(new Style());
    for (const [key, value] of Object.entries(attributes)) {
      if (key === "$rect") this.rect = [...value];
      else if (key === "$style") this.computed = { ...value };
      else if (key === "$pseudo") this.pseudos = { ...value };
      else this.attrs.set(key, String(value));
    }
  }
  get nodeType() {
    return 1;
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument.documentElement;
  }
  get id() {
    return this.getAttribute("id") || "";
  }
  get className() {
    return this.getAttribute("class") || "";
  }
  set className(value) {
    this.setAttribute("class", value);
  }
  get classList() {
    return (this.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  }
  get dataset() {
    return new Proxy(
      {},
      {
        get: (_target, key) => this.getAttribute("data-" + String(key).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())) ?? undefined,
        set: (_target, key, value) => {
          this.setAttribute("data-" + String(key).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), value);
          return true;
        },
      },
    );
  }
  get hidden() {
    return this.hasAttribute("hidden");
  }
  set hidden(value) {
    if (value) this.setAttribute("hidden", "");
    else this.removeAttribute("hidden");
  }
  get attributes() {
    return [...this.attrs].map(([name, value]) => ({ name, value }));
  }
  get childNodes() {
    return [{ nodeType: 3, nodeValue: this.text }, ...this.children];
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  hasAttribute(name) {
    return this.attrs.has(name);
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.text = String(value);
  }
  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === "string") {
        this.text += node;
        continue;
      }
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  after(...nodes) {
    const parent = this.parentElement;
    if (!parent) return;
    let at = parent.children.indexOf(this) + 1;
    for (const node of nodes) {
      node.remove();
      node.parentElement = parent;
      parent.children.splice(at++, 0, node);
    }
  }
  remove() {
    const parent = this.parentElement;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }
  cloneNode(deep = false) {
    const copy = new FakeElement(this.ownerDocument, this.localName);
    copy.attrs = new Map(this.attrs);
    copy.rect = [...this.rect];
    copy.computed = { ...this.computed };
    copy.pseudos = this.pseudos && { ...this.pseudos };
    if (deep) for (const child of this.children) copy.append(child.cloneNode(true));
    return copy;
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement) if (node === this) return true;
    return false;
  }
  descendants() {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  matches(selector) {
    return matchesList(this, selectorList(selector));
  }
  closest(selector) {
    const list = selectorList(selector);
    for (let node = this; node; node = node.parentElement) if (matchesList(node, list)) return node;
    return null;
  }
  querySelectorAll(selector) {
    const scoped = /^\s*:scope\s*>\s*/.exec(selector);
    if (scoped) {
      const list = selectorList(selector.slice(scoped[0].length));
      return this.children.filter((element) => matchesList(element, list));
    }
    const list = selectorList(selector);
    return this.descendants().filter((element) => matchesList(element, list));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  compareDocumentPosition(other) {
    const order = this.ownerDocument.documentElement.descendants();
    const mine = order.indexOf(this),
      theirs = order.indexOf(other);
    if (this.contains(other)) return 20;
    if (other.contains(this)) return 10;
    return theirs < mine ? 2 : 4;
  }
  getBoundingClientRect() {
    const [x, y, width, height] = this.rect;
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
  }
  getClientRects() {
    return this.rect[2] > 0 || this.rect[3] > 0 ? [this.getBoundingClientRect()] : [];
  }
  checkVisibility() {
    if (this.closest("[hidden]")) return false;
    return this.rect[2] > 0 && this.rect[3] > 0;
  }
}

export class FakeDocument {
  constructor({ width = 1522, height = 927 } = {}) {
    this.documentElement = new FakeElement(this, "html");
    this.body = new FakeElement(this, "body");
    this.documentElement.append(this.body);
    this.activeElement = this.body;
    this.defaultView = {
      innerWidth: width,
      innerHeight: height,
      getComputedStyle: (element, pseudo) =>
        pseudo
          ? { content: "none", ...element.pseudos?.[pseudo] }
          : {
        position: "static",
        pointerEvents: "auto",
        display: "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "transparent",
        backgroundImage: "none",
        ...element.computed,
      },
    };
  }
  createElement(tag) {
    return new FakeElement(this, tag);
  }
  querySelectorAll(selector) {
    return this.documentElement.matches(selector)
      ? [this.documentElement, ...this.documentElement.querySelectorAll(selector)]
      : this.documentElement.querySelectorAll(selector);
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function build(document, node) {
  if (typeof node === "string") return node;
  const [tag, maybeAttributes, ...rest] = node;
  const attributes = maybeAttributes && typeof maybeAttributes === "object" && !Array.isArray(maybeAttributes) ? maybeAttributes : {};
  const children = attributes === maybeAttributes ? rest : [maybeAttributes, ...rest].filter((child) => child !== undefined);
  const element = new FakeElement(document, tag, attributes);
  for (const child of children) element.append(build(document, child));
  return element;
}

/** Build a document from a snapshot object: { app, version, viewport: [w, h], body: [node...] }. */
export function documentFromSnapshot(snapshot) {
  const [width, height] = snapshot.viewport || [1522, 927];
  const document = new FakeDocument({ width, height });
  for (const node of snapshot.body) document.body.append(build(document, node));
  return document;
}
/** Load a DOM snapshot file. */
export function loadDomSnapshot(file) {
  const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  return { document: documentFromSnapshot(snapshot), snapshot };
}

/** Find a fixture element by its data-fixture-id marker (test-only attribute). */
export function byFixtureId(document, id) {
  return document.querySelector(`[data-fixture-id="${id}"]`);
}
