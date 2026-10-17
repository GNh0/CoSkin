import test from "node:test";
import assert from "node:assert/strict";
import {
  BackgroundView,
  GreetingVisibility,
} from "../src/renderer/background-view.js";
import {
  structuralShellPaintSources,
  discoverPaintSources,
} from "../src/renderer/adapter-paint.js";
import { visibleMainSurfaces } from "../src/renderer/adapter.js";
import { featurePagePaintSources } from "../src/renderer/page-surfaces.js";
import { NativePaintScope } from "../src/renderer/native-paint.js";
import { mutationNeedsDiscovery } from "../src/renderer/mutation-impact.js";

const descendants = (element) => [
  element,
  ...element.children.flatMap(descendants),
];
function matches(element, selector) {
  return selector.split(",").some((part) => {
    const tag = part.trim().match(/^[a-z][\w-]*/i)?.[0];
    if (tag && tag.toUpperCase() !== element.tagName) return false;
    const id = part.trim().match(/#([\w-]+)/)?.[1];
    if (id && element.getAttribute("id") !== id) return false;
    const classes = [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    if (
      !classes.every((name) =>
        (element.getAttribute("class") || "").split(" ").includes(name),
      )
    )
      return false;
    return [
      ...part.matchAll(/\[([\w-]+)(?:(=|\*=|~=)"([^"]*)"(?:\s+(i))?)?\]/g),
    ].every((m) => {
      const actual = element.getAttribute(m[1]);
      if (actual === null) return false;
      if (!m[2]) return true;
      const value = m[4] ? actual.toLowerCase() : actual;
      const expected = m[4] ? m[3].toLowerCase() : m[3];
      return m[2] === "*="
        ? value.includes(expected)
        : m[2] === "~="
          ? value.split(/\s+/).includes(expected)
          : value === expected;
    });
  });
}
class Element extends EventTarget {
  constructor(tag, owner) {
    super();
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.ownerDocument = owner;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.inert = false;
    this.scrollTop = 0;
    this.value = "";
    this.clientWidth = 1000;
    this.scrollWidth = 1000;
    const styles = new Map();
    this.style = {
      getPropertyValue: (key) => styles.get(key)?.value || "",
      getPropertyPriority: (key) => styles.get(key)?.priority || "",
      setProperty: (key, value, priority = "") =>
        styles.set(key, { value, priority }),
      removeProperty: (key) => styles.delete(key),
    };
    this.rect = { top: 0, bottom: 40, height: 40, width: 1000, right: 1000 };
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value));
  }
  getAttribute(key) {
    return this.attributes.get(key) ?? null;
  }
  get isConnected() {
    return this.ownerDocument?.body?.contains(this) ?? false;
  }
  get nextElementSibling() {
    return (
      this.parentElement?.children[
        this.parentElement.children.indexOf(this) + 1
      ] || null
    );
  }
  matches(selector) {
    return matches(this, selector);
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement)
      if (el.matches(selector)) return el;
    return null;
  }
  querySelectorAll(selector) {
    return descendants(this)
      .slice(1)
      .filter((el) => el.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  contains(element) {
    return descendants(this).includes(element);
  }
  append(...elements) {
    for (const element of elements) {
      element.remove();
      element.parentElement = this;
      this.children.push(element);
    }
  }
  insertBefore(element, before) {
    element.remove();
    element.parentElement = this;
    const index = before ? this.children.indexOf(before) : this.children.length;
    assert.ok(index >= 0);
    this.children.splice(index, 0, element);
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children.splice(
        this.parentElement.children.indexOf(this),
        1,
      );
    this.parentElement = null;
  }
  getBoundingClientRect() {
    return this.tagName === "BUTTON"
      ? { ...this.rect, width: 110, right: 850 }
      : this.rect;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
}
function fixture() {
  const doc = new EventTarget();
  doc.createElement = (tag) => new Element(tag, doc);
  doc.documentElement = { lang: "ko" };
  doc.body = doc.createElement("body");
  doc.activeElement = doc.body;
  doc.querySelectorAll = (selector) => doc.body.querySelectorAll(selector);
  globalThis.document = doc;
  globalThis.innerWidth = 1000;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  globalThis.getComputedStyle = (element) => ({
    display: element.display || "flex",
    flexDirection: "row",
    visibility: element.visibility || "visible",
    opacity: element.style.getPropertyValue("opacity") || "1",
    webkitAppRegion: element.region || "none",
  });
  const header = doc.createElement("header");
  header.setAttribute("class", "h-toolbar draggable");
  const controls = doc.createElement("div");
  controls.setAttribute("data-window-controls", "");
  header.append(controls);
  const shell = doc.createElement("div"),
    foreground = doc.createElement("main"),
    input = doc.createElement("textarea");
  input.value = "unsent draft";
  foreground.scrollTop = 123;
  foreground.append(input);
  shell.append(header, foreground);
  doc.body.append(shell);
  const root = doc.createElement("div");
  root.style.setProperty("top", "40px");
  doc.body.append(root);
  const backgroundLayer = doc.createElement("div");
  backgroundLayer.style.setProperty("clip-path", "inset(80px 0 0 0)");
  root.append(backgroundLayer);
  const video = {},
    player = {
      video,
      viewportTop: 40,
      resizeCount: 0,
      resize() {
        this.resizeCount++;
      },
      setViewportTop(value) {
        this.viewportTop = value;
      },
    };
  const decoration = {
    root,
    target: { target: "app.background" },
    style: { background: { image: "sha256:fixture", color: "#171b24" } },
    players: new Map([["background", player]]),
    layers: { background: backgroundLayer },
  };
  const c = {
    decorations: new Map([[root, decoration]]),
    disposed: false,
    renderCount: 0,
    render() {
      this.renderCount++;
      player.setViewportTop(40);
      view.refresh();
    },
  };
  const view = new BackgroundView(c);
  view.refresh();
  return {
    doc,
    shell,
    header,
    controls,
    foreground,
    input,
    root,
    backgroundLayer,
    player,
    decoration,
    c,
    view,
  };
}
test("an unchanged background button does not recreate its text or rewrite accessibility state on every render", () => {
  const f = fixture();
  f.view.refresh();
  let writes = 0;
  for (const key of ["textContent", "title", "disabled"]) {
    let current = f.view.button[key];
    Object.defineProperty(f.view.button, key, {
      get: () => current,
      set: (value) => {
        current = value;
        writes++;
      },
      configurable: true,
    });
  }
  const setAttribute = f.view.button.setAttribute.bind(f.view.button);
  f.view.button.setAttribute = (...args) => {
    writes++;
    setAttribute(...args);
  };
  f.view.refresh();
  f.view.refresh();
  assert.equal(writes, 0);
  f.view.dispose();
});
test("background-only keeps native controls and reuses the player; Esc restores draft, scroll, focus and original paint", () => {
  const f = fixture();
  f.foreground.style.setProperty("visibility", "visible", "important");
  f.input.focus();
  f.view.button.dispatchEvent(new Event("pointerdown"));
  f.view.button.focus();
  const children = f.doc.body.children.length;
  assert.equal(f.view.toggle(true), true);
  assert.equal(f.root.style.getPropertyValue("top"), "40px");
  assert.equal(f.root.style.getPropertyValue("z-index"), "2147483000");
  assert.equal(f.foreground.style.getPropertyValue("visibility"), "hidden");
  assert.equal(f.foreground.inert, true);
  assert.equal(f.header.inert, false);
  assert.equal(f.header.style.getPropertyValue("visibility"), "");
  assert.equal(f.decoration.players.get("background"), f.player);
  assert.equal(f.doc.body.children.length, children);
  assert.equal(f.player.viewportTop, 0);
  const escape = new Event("keydown", { cancelable: true });
  Object.defineProperty(escape, "key", { value: "Escape" });
  f.doc.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(f.view.active, false);
  assert.equal(f.foreground.style.getPropertyValue("visibility"), "visible");
  assert.equal(
    f.foreground.style.getPropertyPriority("visibility"),
    "important",
  );
  assert.equal(f.foreground.inert, false);
  assert.equal(f.input.value, "unsent draft");
  assert.equal(f.foreground.scrollTop, 123);
  assert.equal(f.doc.activeElement, f.input);
  assert.equal(f.c.renderCount, 1);
  assert.equal(f.player.viewportTop, 40);
  f.view.dispose();
});
test("embedded browser visibility overrides cannot escape background-only; restore preserves the same guest and host styles", () => {
  const f = fixture();
  const portal = f.doc.createElement("div"),
    host = f.doc.createElement("div"),
    guest = f.doc.createElement("webview");
  portal.setAttribute("data-embedded-frame-host-root", "true");
  portal.style.setProperty("opacity", "0.8", "important");
  host.style.setProperty("visibility", "visible");
  host.style.setProperty("opacity", "1");
  guest.setAttribute("src", "http://127.0.0.1:4283/");
  host.append(guest);
  portal.append(host);
  f.doc.body.append(portal);
  const originalRect = { ...guest.rect };
  f.view.toggle(true);
  assert.equal(f.view.diagnostics().embeddedHosts, 2);
  assert.equal(f.view.diagnostics().hiddenEmbeddedHosts, 2);
  assert.equal(portal.style.getPropertyValue("opacity"), "0");
  assert.equal(host.style.getPropertyValue("visibility"), "visible");
  assert.equal(guest.getAttribute("src"), "http://127.0.0.1:4283/");
  assert.deepEqual(guest.rect, originalRect);
  const latePortal = f.doc.createElement("div"),
    lateGuest = f.doc.createElement("iframe");
  latePortal.setAttribute("data-browser-host-root", "");
  latePortal.append(lateGuest);
  f.doc.body.append(latePortal);
  assert.equal(
    mutationNeedsDiscovery([
      {
        type: "childList",
        target: f.doc.body,
        addedNodes: [latePortal],
        removedNodes: [],
      },
    ]),
    true,
  );
  f.view.refresh();
  assert.equal(f.view.diagnostics().hiddenEmbeddedHosts, 3);
  f.view.toggle(false);
  assert.equal(f.view.diagnostics().hiddenEmbeddedHosts, 0);
  assert.equal(portal.style.getPropertyValue("opacity"), "0.8");
  assert.equal(portal.style.getPropertyPriority("opacity"), "important");
  assert.equal(latePortal.style.getPropertyValue("opacity"), "");
  assert.equal(guest.parentElement, host);
  assert.equal(guest.getAttribute("src"), "http://127.0.0.1:4283/");
  f.view.dispose();
});
test("the button stays in native flex flow with added controls and falls back when there is no room", () => {
  const f = fixture();
  const native = f.doc.createElement("button");
  f.header.insertBefore(native, f.view.button);
  f.view.refresh();
  assert.equal(f.view.button.nextElementSibling, f.controls);
  assert.equal(f.header.children[0], native);
  f.header.scrollWidth = 1200;
  f.view.refresh();
  assert.equal(f.view.button.parentElement, null);
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperties(event, {
    altKey: { value: true },
    shiftKey: { value: true },
    code: { value: "KeyB" },
  });
  f.doc.dispatchEvent(event);
  assert.equal(f.view.active, true);
  f.header.scrollWidth = 1000;
  f.view.refresh();
  assert.ok(f.view.button.parentElement === f.header);
  assert.equal(f.view.toggle(false), true);
  f.view.dispose();
});

test("background-only excludes the native titlebar once and restores the original image clip on exit", () => {
  const f = fixture();
  const sourceClip = f.backgroundLayer.style.getPropertyValue("clip-path");
  f.view.toggle(true);
  assert.equal(f.root.style.getPropertyValue("top"), "40px");
  assert.equal(f.backgroundLayer.style.getPropertyValue("clip-path"), "none");
  assert.equal(f.player.viewportTop, 0);
  assert.equal(f.decoration.players.get("background"), f.player);
  f.view.toggle(false);
  assert.equal(
    f.backgroundLayer.style.getPropertyValue("clip-path"),
    sourceClip,
  );
  f.view.dispose();
});

test("a new controller releases inherited native visibility once before any background-only toggle", async () => {
  const f = fixture(),
    calls = [];
  f.c.request = async (_op, data) => {
    calls.push(data.active);
    return { supported: true };
  };
  f.view.refresh();
  await f.view.nativeTask;
  f.view.refresh();
  await f.view.nativeTask;
  assert.deepEqual(calls, [false]);
  f.view.dispose();
});

test("native browser hide and restore remain ordered when Esc or disposal interrupts a pending toggle", async () => {
  const f = fixture(),
    calls = [];
  let finishHide;
  f.c.request = (op, data) => {
    calls.push({ op, ...data });
    return data.active
      ? new Promise((resolve) => {
          finishHide = resolve;
        })
      : Promise.resolve({ supported: true });
  };
  f.view.toggle(true);
  f.view.refresh();
  await Promise.resolve();
  assert.deepEqual(calls, [{ op: "background-view", active: true }]);
  f.view.toggle(false);
  f.view.dispose();
  finishHide({ supported: true });
  await f.view.nativeTask;
  assert.deepEqual(calls, [
    { op: "background-view", active: true },
    { op: "background-view", active: false },
  ]);
  assert.equal(f.view.nativeSupported, true);
});

test("removing the selected background restores the native browser as well as the foreground", async () => {
  const f = fixture(),
    calls = [];
  f.c.request = async (_op, data) => {
    calls.push(data.active);
    return { supported: true };
  };
  f.view.toggle(true);
  await f.view.nativeTask;
  f.root.remove();
  f.view.refresh();
  await f.view.nativeTask;
  assert.deepEqual(calls, [true, false]);
  assert.equal(f.view.active, false);
  assert.equal(f.foreground.inert, false);
  f.view.dispose();
});
test("a retained inert titlebar is ignored and a live div titlebar keeps its native controls", () => {
  const f = fixture();
  const retained = f.doc.createElement("div");
  retained.setAttribute("inert", "");
  const oldHeader = f.doc.createElement("header");
  oldHeader.setAttribute("class", "h-toolbar draggable");
  oldHeader.visibility = "hidden";
  retained.append(oldHeader);
  f.doc.body.insertBefore(retained, f.shell);
  f.header.tagName = "DIV";
  f.view.refresh();
  assert.ok(f.view.button.parentElement === f.header);
  f.view.toggle(true);
  assert.equal(f.header.inert, false);
  assert.equal(f.header.style.getPropertyValue("visibility"), "");
  assert.equal(f.foreground.inert, true);
  f.view.toggle(false);
  assert.equal(retained.getAttribute("inert"), "");
  f.view.dispose();
});
test("a semantic native menu finds its draggable titlebar without a header tag or toolbar class", () => {
  const f = fixture();
  f.header.tagName = "DIV";
  f.header.setAttribute("class", "");
  f.header.region = "drag";
  const menus = f.doc.createElement("nav");
  menus.setAttribute("role", "menubar");
  f.header.insertBefore(menus, f.controls);
  f.view.refresh();
  assert.ok(f.view.button.parentElement === f.header);
  f.view.toggle(true);
  assert.equal(f.header.inert, false);
  assert.equal(f.root.style.getPropertyValue("top"), "40px");
  f.view.dispose();
});
test("new foreground is covered and a relocated native titlebar is released without losing external paint", () => {
  const f = fixture();
  f.view.toggle(true);
  const extra = f.doc.createElement("aside");
  f.doc.body.append(extra);
  f.view.refresh();
  assert.equal(extra.inert, true);
  assert.equal(extra.style.getPropertyValue("visibility"), "hidden");
  f.foreground.append(f.header);
  f.view.refresh();
  assert.equal(f.foreground.inert, false);
  assert.equal(f.foreground.style.getPropertyValue("visibility"), "");
  assert.equal(f.input.inert, true);
  assert.equal(f.header.inert, false);
  extra.style.setProperty("visibility", "collapse");
  f.view.refresh();
  f.view.toggle(false);
  assert.equal(extra.style.getPropertyValue("visibility"), "collapse");
  assert.equal(extra.inert, false);
  f.view.dispose();
});
test("missing or removed background never leaves foreground inert or a stale pressed button", () => {
  const f = fixture();
  f.c.decorations.clear();
  f.view.refresh();
  assert.equal(f.view.toggle(true), false);
  assert.equal(f.foreground.inert, false);
  assert.equal(f.view.button.disabled, true);
  f.c.decorations.set(f.root, f.decoration);
  f.view.toggle(true);
  f.root.remove();
  f.view.refresh();
  assert.equal(f.view.active, false);
  assert.equal(f.foreground.inert, false);
  assert.equal(f.view.button.getAttribute("aria-pressed"), "false");
  f.view.dispose();
});
test("project greeting in a div hides with its decorative icon and leaves quoted prompts and controls visible", () => {
  const f = fixture();
  const prompt = f.doc.createElement("div"),
    icon = f.doc.createElement("svg"),
    heading = f.doc.createElement("div");
  heading.textContent = "CustomCodex에서 무엇을 만들어볼까요?";
  prompt.append(icon, heading);
  f.foreground.append(prompt);
  const message = f.doc.createElement("article"),
    quote = f.doc.createElement("h2"),
    quotedIcon = f.doc.createElement("svg");
  quote.textContent = heading.textContent;
  message.append(quote, quotedIcon);
  f.foreground.append(message);
  const visibility = new GreetingVisibility();
  visibility.refresh(true);
  assert.equal(heading.style.getPropertyValue("visibility"), "hidden");
  assert.equal(icon.style.getPropertyValue("visibility"), "hidden");
  assert.equal(quote.style.getPropertyValue("visibility"), "");
  assert.equal(quotedIcon.style.getPropertyValue("visibility"), "");
  assert.equal(f.input.style.getPropertyValue("visibility"), "");
  visibility.refresh(false);
  assert.equal(heading.style.getPropertyValue("visibility"), "");
  assert.equal(icon.style.getPropertyValue("visibility"), "");
  visibility.dispose();
  f.view.dispose();
});

test("greeting hiding excludes chat messages and controls and restores the latest app visibility", () => {
  const f = fixture();
  const heading = f.doc.createElement("h1"),
    icon = f.doc.createElement("svg");
  heading.textContent = "무엇을 만들까요?";
  f.foreground.append(heading, icon);
  const message = f.doc.createElement("article"),
    quote = f.doc.createElement("h1");
  quote.textContent = heading.textContent;
  message.append(quote);
  f.foreground.append(message);
  const visibility = new GreetingVisibility();
  visibility.refresh(true);
  assert.equal(heading.style.getPropertyValue("visibility"), "hidden");
  assert.equal(icon.style.getPropertyValue("visibility"), ""); // Input in the parent is protected.
  assert.equal(quote.style.getPropertyValue("visibility"), "");
  assert.equal(f.input.style.getPropertyValue("visibility"), "");
  heading.style.setProperty("visibility", "collapse");
  visibility.refresh(true);
  visibility.refresh(false);
  assert.equal(heading.style.getPropertyValue("visibility"), "collapse");
  const greeting = f.doc.createElement("div"),
    title = f.doc.createElement("h2"),
    glyph = f.doc.createElement("svg");
  title.textContent = "What would you like to build?";
  greeting.append(title, glyph);
  f.foreground.append(greeting);
  visibility.refresh(true);
  assert.equal(glyph.style.getPropertyValue("visibility"), "hidden");
  visibility.dispose();
  assert.equal(glyph.style.getPropertyValue("visibility"), "");
  f.view.dispose();
});
test("native project hero with an inline project selector hides its text, logo and home suggestions without hiding the composer", () => {
  const f = fixture();
  const hero = f.doc.createElement("div"),
    logoWrapper = f.doc.createElement("div"),
    logo = f.doc.createElement("svg"),
    heading = f.doc.createElement("div"),
    title = f.doc.createElement("span"),
    project = f.doc.createElement("button");
  heading.setAttribute("data-feature", "game-source");
  heading.setAttribute("class", "heading-xl text-center");
  heading.textContent = "CustomCodex에서 무엇을 만들어볼까요?";
  title.textContent = heading.textContent;
  project.setAttribute("type", "button");
  project.textContent = "CustomCodex";
  title.append(project);
  heading.append(title);
  logoWrapper.append(logo);
  hero.append(logoWrapper, heading);
  const suggestions = f.doc.createElement("div"),
    suggestion = f.doc.createElement("button"),
    elsewhere = f.doc.createElement("aside"),
    otherSuggestion = f.doc.createElement("button");
  suggestions.setAttribute("class", "group/home-suggestion-list-item relative");
  suggestion.setAttribute("data-home-suggestion-id", "local-project-task");
  suggestion.setAttribute("aria-describedby", "project-task-tooltip");
  suggestions.append(suggestion);
  f.foreground.append(hero, suggestions);
  otherSuggestion.setAttribute(
    "data-home-suggestion-id",
    "unrelated-page-task",
  );
  elsewhere.append(otherSuggestion);
  f.doc.body.append(elsewhere);
  const tooltip = f.doc.createElement("div"),
    otherTooltip = f.doc.createElement("div");
  tooltip.setAttribute("id", "project-task-tooltip");
  tooltip.setAttribute("role", "tooltip");
  otherTooltip.setAttribute("id", "other-tooltip");
  otherTooltip.setAttribute("role", "tooltip");
  f.doc.body.append(tooltip, otherTooltip);
  const visibility = new GreetingVisibility();
  visibility.refresh(true);
  assert.equal(heading.style.getPropertyValue("visibility"), "hidden");
  assert.equal(logo.style.getPropertyValue("visibility"), "hidden");
  assert.equal(suggestions.style.getPropertyValue("visibility"), "hidden");
  assert.equal(tooltip.style.getPropertyValue("visibility"), "hidden");
  assert.equal(otherSuggestion.style.getPropertyValue("visibility"), "");
  assert.equal(otherTooltip.style.getPropertyValue("visibility"), "");
  assert.equal(f.input.style.getPropertyValue("visibility"), "");
  visibility.refresh(false);
  for (const element of [heading, logo, suggestions, tooltip])
    assert.equal(element.style.getPropertyValue("visibility"), "");
  visibility.dispose();
  f.view.dispose();
});

test("Home task suggestions and a later linked tooltip hide before the hero mounts", () => {
  const f = fixture();
  f.foreground.setAttribute("data-new-tab-scroll-root", "");
  const row = f.doc.createElement("div"),
    trigger = f.doc.createElement("button"),
    tooltip = f.doc.createElement("div");
  row.setAttribute("class", "group/home-suggestion-list-item relative");
  trigger.setAttribute("data-home-suggestion-id", "local-project-task");
  row.append(trigger);
  f.foreground.append(row);
  const message = f.doc.createElement("article"),
    quotedRow = f.doc.createElement("div");
  quotedRow.setAttribute("class", "group/home-suggestion-list-item");
  message.append(quotedRow);
  f.foreground.append(message);
  const visibility = new GreetingVisibility();
  visibility.refresh(true);
  assert.equal(row.style.getPropertyValue("visibility"), "hidden");
  assert.equal(quotedRow.style.getPropertyValue("visibility"), "");
  trigger.setAttribute("aria-describedby", "late-home-tooltip");
  tooltip.setAttribute("id", "late-home-tooltip");
  tooltip.setAttribute("role", "tooltip");
  f.doc.body.append(tooltip);
  visibility.refresh(true);
  assert.equal(tooltip.style.getPropertyValue("visibility"), "hidden");
  assert.equal(f.input.style.getPropertyValue("visibility"), "");
  visibility.refresh(false);
  assert.equal(row.style.getPropertyValue("visibility"), "");
  assert.equal(tooltip.style.getPropertyValue("visibility"), "");
  visibility.dispose();
  f.view.dispose();
});

test("streamed paragraphs do not rediscover decorations while a newly mounted greeting does", () => {
  const f = fixture();
  const message = f.doc.createElement("article"),
    paragraph = f.doc.createElement("p"),
    greeting = f.doc.createElement("p");
  paragraph.textContent = "A new conversation paragraph";
  greeting.textContent = "무엇을 만들까요?";
  message.append(paragraph);
  f.foreground.append(message, greeting);
  const mutation = (target, added) => ({
    type: "childList",
    target,
    addedNodes: [added],
    removedNodes: [],
  });
  assert.equal(mutationNeedsDiscovery([mutation(message, paragraph)]), false);
  assert.equal(
    mutationNeedsDiscovery([mutation(f.foreground, greeting)]),
    true,
  );
  message.append(greeting);
  assert.equal(mutationNeedsDiscovery([mutation(message, greeting)]), false);
  f.view.dispose();
});

test("new page shell wrappers are detected by geometry while the computer panel and message cards keep native paint", () => {
  const f = fixture();
  const bounds = {
    left: 0,
    top: 40,
    width: 1000,
    height: 800,
    right: 1000,
    bottom: 840,
  };
  f.foreground.rect = bounds;
  const wrapper = f.doc.createElement("div");
  wrapper.rect = bounds;
  const computer = f.doc.createElement("aside");
  computer.rect = { ...bounds, left: 700, width: 300 };
  computer.style.setProperty("background-color", "navy");
  const message = f.doc.createElement("article");
  message.rect = { ...bounds, width: 1000 };
  const embed = f.doc.createElement("webview");
  embed.rect = bounds;
  computer.append(embed);
  wrapper.append(computer, message);
  f.foreground.append(wrapper);
  assert.deepEqual(structuralShellPaintSources(f.doc.body), [
    f.foreground,
    wrapper,
  ]);
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
  f.view.dispose();
});

test("Dot messaging and the outer right pane are discovered while bubbles and the computer preview keep native paint", () => {
  const f = fixture();
  const bounds = {
    left: 365,
    top: 160,
    width: 681,
    height: 763,
    right: 1046,
    bottom: 923,
  };
  const focus = f.doc.createElement("div");
  focus.setAttribute("data-app-shell-focus-area", "main");
  focus.rect = bounds;
  f.foreground.append(focus);
  let parent = focus;
  for (let depth = 0; depth < 12; depth++) {
    const wrapper = f.doc.createElement("div");
    wrapper.rect = bounds;
    parent.append(wrapper);
    parent = wrapper;
  }
  const messaging = parent;
  messaging.setAttribute("class", "messaging-root messaging-embedded");
  messaging.style.setProperty("background-color", "rgb(24, 24, 24)");
  const thread = f.doc.createElement("main");
  thread.rect = bounds;
  thread.setAttribute("class", "thread-pane");
  thread.style.setProperty("background-color", "rgb(24, 24, 24)");
  messaging.append(thread);
  const bubble = f.doc.createElement("article");
  bubble.rect = bounds;
  bubble.style.setProperty("background-color", "navy");
  thread.append(bubble);
  const right = f.doc.createElement("aside"),
    computer = f.doc.createElement("div");
  right.setAttribute("data-app-shell-focus-area", "right-panel");
  right.rect = { ...bounds, left: 1046, right: 1518, width: 472 };
  computer.setAttribute("data-app-shell-compact-page-gutter", "true");
  computer.setAttribute("data-codex-cloud-computer", "true");
  computer.rect = right.rect;
  computer.style.setProperty("background-color", "navy");
  right.append(computer);
  f.foreground.append(right);
  const sources = discoverPaintSources("app.background", f.doc.body).map(
    (s) => s.element,
  );
  assert.ok(sources.includes(messaging));
  assert.ok(sources.includes(thread));
  assert.ok(!sources.includes(bubble));
  assert.ok(sources.includes(right));
  assert.ok(!sources.includes(computer));
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
  f.view.dispose();
});

test("the observed agent pane gutter gets a readable backdrop while functional content keeps its paint", () => {
  const f = fixture();
  const bounds = {
    left: 1046,
    top: 160,
    width: 472,
    height: 763,
    right: 1518,
    bottom: 923,
  };
  const pane = f.doc.createElement("aside");
  pane.setAttribute("data-app-shell-focus-area", "right-panel");
  pane.rect = bounds;
  f.foreground.append(pane);
  let parent = pane;
  for (let depth = 0; depth < 6; depth++) {
    const wrapper = f.doc.createElement("div");
    wrapper.rect = bounds;
    parent.append(wrapper);
    parent = wrapper;
  }
  const gutter = f.doc.createElement("div");
  gutter.setAttribute("data-app-shell-compact-page-gutter", "true");
  gutter.rect = bounds;
  gutter.style.setProperty("background-color", "rgb(24, 24, 24)");
  parent.append(gutter);
  const message = f.doc.createElement("article"),
    editor = f.doc.createElement("div"),
    embed = f.doc.createElement("iframe");
  editor.setAttribute("class", "monaco-editor");
  for (const content of [message, editor, embed]) {
    content.rect = bounds;
    content.style.setProperty("background-color", "navy");
    gutter.append(content);
  }
  const descriptors = discoverPaintSources("app.background", f.doc.body);
  assert.equal(
    descriptors.find((s) => s.element === gutter)?.panelBackdrop,
    true,
  );
  for (const content of [message, editor, embed]) {
    assert.ok(!descriptors.some((s) => s.element === content));
    assert.equal(content.style.getPropertyValue("background-color"), "navy");
  }
  const late = f.doc.createElement("div");
  late.rect = bounds;
  gutter.append(late);
  assert.equal(
    mutationNeedsDiscovery([
      {
        type: "childList",
        target: gutter,
        addedNodes: [late],
        removedNodes: [],
      },
    ]),
    true,
  );
  f.view.dispose();
});

test("a computer tab's opaque outer branch is discovered without painting its preview or overlapping sibling", () => {
  const f = fixture();
  const bounds = {
    left: 1046,
    top: 160,
    width: 472,
    height: 763,
    right: 1518,
    bottom: 923,
  };
  const pane = f.doc.createElement("aside");
  pane.setAttribute("data-app-shell-focus-area", "right-panel");
  pane.rect = bounds;
  f.foreground.append(pane);
  const branch = f.doc.createElement("div"),
    sibling = f.doc.createElement("div");
  for (const element of [branch, sibling]) {
    element.rect = bounds;
    pane.append(element);
  }
  const outer = f.doc.createElement("div"),
    computer = f.doc.createElement("div"),
    video = f.doc.createElement("video");
  outer.rect = computer.rect = bounds;
  outer.style.setProperty("background-color", "rgb(24, 24, 24)");
  computer.setAttribute("data-codex-cloud-computer", "true");
  computer.style.setProperty("background-color", "navy");
  video.rect = { ...bounds, height: 330, bottom: 490 };
  branch.append(outer);
  outer.append(computer);
  computer.append(video);
  const sources = discoverPaintSources("app.background", f.doc.body);
  assert.ok(sources.some((s) => s.element === outer));
  for (const element of [computer, video, sibling])
    assert.ok(!sources.some((s) => s.element === element));
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
  assert.equal(
    mutationNeedsDiscovery([
      {
        type: "childList",
        target: outer,
        addedNodes: [computer],
        removedNodes: [],
      },
    ]),
    true,
  );
  const content = f.doc.createElement("div");
  video.append(content);
  assert.equal(
    mutationNeedsDiscovery([
      {
        type: "childList",
        target: video,
        addedNodes: [content],
        removedNodes: [],
      },
    ]),
    false,
  );
  f.view.dispose();
});

test("a late plain full-area page wrapper is discovered without rediscovering streamed message content", () => {
  const f = fixture();
  const bounds = {
    left: 0,
    top: 40,
    width: 1000,
    height: 800,
    right: 1000,
    bottom: 840,
  };
  const wrapper = f.doc.createElement("div"),
    late = f.doc.createElement("section");
  wrapper.rect = late.rect = bounds;
  f.foreground.append(wrapper);
  wrapper.append(late);
  const mutation = {
    type: "childList",
    target: wrapper,
    addedNodes: [late],
    removedNodes: [],
  };
  assert.equal(mutationNeedsDiscovery([mutation]), true);
  const message = f.doc.createElement("article");
  wrapper.append(message);
  message.append(late);
  assert.equal(
    mutationNeedsDiscovery([{ ...mutation, target: message }]),
    false,
  );
  f.view.dispose();
});

function featurePageFixture() {
  const f = fixture();
  f.foreground.remove();
  f.shell.setAttribute("data-app-shell-frame", "true");
  f.shell.setAttribute("data-app-shell-page-surface", "true");
  const workspace = f.doc.createElement("div");
  workspace.setAttribute("data-app-shell-workspace-row", "true");
  workspace.rect = {
    left: 0,
    top: 40,
    right: 1000,
    bottom: 840,
    width: 1000,
    height: 800,
  };
  const sidebar = f.doc.createElement("aside");
  sidebar.setAttribute("data-app-shell-left-panel-appearance", "default");
  sidebar.rect = { ...workspace.rect, width: 300, right: 300 };
  const page = f.doc.createElement("div");
  page.setAttribute("class", "flex h-full min-h-0 flex-col bg-surface");
  page.rect = { ...workspace.rect, left: 300, width: 700 };
  const decorative = f.doc.createElement("div");
  decorative.setAttribute("aria-hidden", "true");
  decorative.setAttribute("class", "_PageSurface_current_2");
  decorative.rect = workspace.rect;
  workspace.append(decorative, sidebar, page);
  f.shell.append(workspace);
  return { ...f, workspace, sidebar, page, decorative };
}

test("native feature page roots receive the main theme without decorating cached pages or the sidebar", () => {
  const f = featurePageFixture();
  const cached = f.doc.createElement("div");
  cached.rect = f.page.rect;
  cached.setAttribute("aria-hidden", "true");
  const owned = f.doc.createElement("div");
  owned.rect = f.page.rect;
  owned.setAttribute("data-coskin-ui", "");
  f.workspace.append(cached, owned);
  assert.deepEqual(visibleMainSurfaces(f.doc), [f.page]);
  assert.ok(featurePagePaintSources(f.doc.body).includes(f.decorative));
  assert.ok(!featurePagePaintSources(f.doc.body).includes(cached));
  f.shell.setAttribute("data-app-shell-page-surface", "false");
  assert.deepEqual(visibleMainSurfaces(f.doc), []);
  f.view.dispose();
});

test("Sites split toolbar and inset list lose their opaque shell paint while previews and controls retain theirs", () => {
  const f = featurePageFixture();
  const toolbar = f.doc.createElement("header");
  toolbar.setAttribute("data-app-shell-overlay-page-header", "true");
  toolbar.rect = { ...f.page.rect, height: 80, bottom: 120 };
  const layout = f.doc.createElement("div");
  layout.setAttribute("data-new-slate-layout", "true");
  layout.rect = { ...f.page.rect, top: 120, height: 720 };
  const list = f.doc.createElement("div");
  list.setAttribute(
    "class",
    "mx-auto flex min-h-full w-full flex-1 flex-col bg-surface",
  );
  list.rect = {
    left: 335,
    top: 240,
    width: 630,
    height: 580,
    right: 965,
    bottom: 820,
  };
  f.page.append(toolbar, layout);
  layout.append(list);
  const thumbnail = f.doc.createElement("div");
  thumbnail.setAttribute("class", "bg-surface");
  thumbnail.rect = {
    left: 350,
    top: 270,
    width: 100,
    height: 65,
    right: 450,
    bottom: 335,
  };
  const card = f.doc.createElement("div");
  card.setAttribute("class", "bg-surface-card");
  card.rect = list.rect;
  const button = f.doc.createElement("button");
  const editor = f.doc.createElement("pre");
  editor.setAttribute("class", "bg-surface");
  editor.rect = list.rect;
  const dialog = f.doc.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("class", "bg-surface");
  dialog.rect = list.rect;
  const embed = f.doc.createElement("webview");
  embed.rect = list.rect;
  list.append(thumbnail, card, button, editor, dialog, embed);
  const expected = [f.page, f.decorative, toolbar, layout, list];
  const protectedContent = [
    f.sidebar,
    thumbnail,
    card,
    button,
    editor,
    dialog,
    embed,
  ];
  for (const element of [...expected, ...protectedContent])
    element.style.setProperty("background-color", "rgb(24, 24, 24)");
  const sources = discoverPaintSources("app.background", f.doc.body);
  for (const element of expected) {
    assert.equal(
      sources.filter((source) => source.element === element).length,
      1,
    );
  }
  for (const element of protectedContent) {
    assert.ok(!sources.some((source) => source.element === element));
  }
  const scope = new NativePaintScope();
  for (const { element } of sources)
    scope.set(element, "background-color", "transparent");
  for (const element of expected)
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "transparent",
    );
  for (const element of protectedContent)
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "rgb(24, 24, 24)",
    );
  scope.dispose();
  for (const element of expected)
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "rgb(24, 24, 24)",
    );
  f.view.dispose();
});

test("the code review empty state uses native page wrappers without changing code content paint", () => {
  const f = featurePageFixture();
  const wrapper = f.doc.createElement("div");
  const empty = f.doc.createElement("section");
  const code = f.doc.createElement("pre");
  for (const element of [wrapper, empty, code]) element.rect = f.page.rect;
  code.style.setProperty("background-color", "navy");
  empty.append(code);
  wrapper.append(empty);
  f.page.append(wrapper);
  const sources = discoverPaintSources("app.background", f.doc.body);
  for (const element of [f.page, wrapper, empty])
    assert.ok(sources.some((source) => source.element === element));
  assert.ok(!sources.some((source) => source.element === code));
  assert.equal(code.style.getPropertyValue("background-color"), "navy");
  f.view.dispose();
});

test("delayed Sites backdrops are rediscovered while streamed review text and small thumbnails are ignored", () => {
  const f = featurePageFixture();
  const late = f.doc.createElement("div");
  late.setAttribute("class", "bg-surface");
  late.rect = {
    left: 335,
    top: 240,
    width: 630,
    height: 580,
    right: 965,
    bottom: 820,
  };
  f.page.append(late);
  const mutation = (target, added) => ({
    type: "childList",
    target,
    addedNodes: [added],
    removedNodes: [],
  });
  assert.equal(mutationNeedsDiscovery([mutation(f.page, late)]), true);
  const article = f.doc.createElement("article");
  article.rect = f.page.rect;
  f.page.append(article);
  article.append(late);
  assert.equal(mutationNeedsDiscovery([mutation(article, late)]), false);
  const thumbnail = f.doc.createElement("div");
  thumbnail.setAttribute("class", "bg-surface");
  thumbnail.rect = {
    left: 350,
    top: 270,
    width: 100,
    height: 65,
    right: 450,
    bottom: 335,
  };
  f.page.append(thumbnail);
  assert.equal(mutationNeedsDiscovery([mutation(f.page, thumbnail)]), false);
  f.view.dispose();
});
