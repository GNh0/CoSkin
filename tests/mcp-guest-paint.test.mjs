import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  mcpGuestPaintProgram,
  MCP_APP_READING_PAINT,
} from "../src/renderer/mcp-guest-paint.js";

const owner = "test-owner";
const normalize = (name, value) => {
  if (!name.startsWith("--") && /^#[a-f0-9]{6}$/i.test(value)) {
    const rgb = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
    return "rgb(" + rgb.join(", ") + ")";
  }
  return value;
};
function style() {
  const values = new Map();
  return {
    writes: 0,
    getPropertyValue: (key) => values.get(key)?.value || "",
    getPropertyPriority: (key) => values.get(key)?.priority || "",
    setProperty(key, value, priority = "") {
      values.set(key, { value: normalize(key, value), priority });
      this.writes++;
    },
    removeProperty(key) {
      values.delete(key);
      this.writes++;
    },
  };
}
function fixture(selected = false) {
  const observers = [],
    raf = new Map(),
    intervals = new Map();
  let next = 0;
  class Element extends EventTarget {
    constructor(tag, doc, classes = "") {
      super();
      Object.assign(this, {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        ownerDocument: doc,
        style: style(),
        classes,
        children: [],
        isConnected: true,
        clientWidth: 900,
        clientHeight: 1000,
        nativeColor: "rgb(24, 24, 24)",
        rect: {
          left: 0,
          top: 0,
          right: 900,
          bottom: 1000,
          width: 900,
          height: 1000,
        },
      });
    }
    append(child) {
      this.children.push(child);
      child.parentElement = this;
    }
    getBoundingClientRect() {
      return this.rect;
    }
    matches(selector) {
      return selector.split(",").some((part) => {
        const tag = part.trim().match(/^[a-z]+/)?.[0];
        if (tag && tag.toUpperCase() !== this.tagName) return false;
        if (part.includes("#root") && this.id !== "root") return false;
        const attributes = [
          ...part.matchAll(/\[([a-z-]+)(?:(~=|\*=)"([^"]*)")?\]/g),
        ];
        if (!attributes.length && !tag) return false;
        return attributes.every(([, name, op, value]) => {
          if (name !== "class") return false;
          return op === "~="
            ? this.classes.split(" ").includes(value)
            : this.classes.includes(value);
        });
      });
    }
    closest(selector) {
      if (this.protected) return this;
      for (let el = this; el; el = el.parentElement)
        if (el.matches(selector)) return el;
      return null;
    }
    querySelectorAll(selector) {
      const all = (el) =>
        el.children.flatMap((child) => [child, ...all(child)]);
      return all(this).filter((el) => el.matches(selector));
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  function doc(inner = false) {
    const document = {
      createElement: (tag) => new Element(tag, document),
      defaultView: {
        getComputedStyle: (element) => ({
          backgroundColor:
            element.style.getPropertyValue("background-color") ||
            element.nativeColor,
        }),
        MutationObserver: class {
          constructor(callback) {
            this.callback = callback;
            observers.push(this);
          }
          observe() {}
          disconnect() {
            this.disconnected = true;
          }
        },
      },
    };
    document.documentElement = document.createElement("html");
    document.body = document.createElement("body");
    document.documentElement.append(document.body);
    document.getElementById = (id) =>
      document.body.querySelectorAll("div,iframe").find((el) => el.id === id) ||
      null;
    document.querySelectorAll = (selector) =>
      document.body.querySelectorAll(selector);
    document.root = document.createElement(inner ? "div" : "iframe");
    document.root.id = "root";
    document.body.append(document.root);
    return document;
  }
  const outer = doc(),
    inner = doc(true);
  outer.root.contentDocument = inner;
  const shell = new Element("div", inner, "relative flex h-screen bg-surface");
  const main = new Element("main", inner, "_MainContentSurface_19cvy_2");
  inner.root.append(shell);
  shell.append(main);
  const page = new Element(
    "div",
    inner,
    selected
      ? "@container/app-shell-detail-panel relative flex h-full bg-surface"
      : "flex h-full bg-surface",
  );
  const section = new Element("section", inner, "h-full min-h-0 bg-surface");
  main.append(page);
  page.append(section);
  const button = new Element("button", inner, "bg-surface");
  const card = new Element("div", inner, "bg-surface");
  card.rect = {
    left: 0,
    top: 100,
    right: 400,
    bottom: 350,
    width: 400,
    height: 250,
  };
  const editor = new Element("div", inner, "bg-surface");
  editor.protected = true;
  const status = new Element("span", inner);
  status.style.setProperty("color", "green");
  section.append(button);
  section.append(card);
  section.append(editor);
  section.append(status);
  const context = vm.createContext({
    document: outer,
    window: {
      location: {
        protocol: "codex-sandbox:",
        hostname: "mcp-app-8a4345.web-sandbox.oaiusercontent.com",
      },
      requestAnimationFrame: (callback) => {
        raf.set(++next, callback);
        return next;
      },
      cancelAnimationFrame: (id) => raf.delete(id),
    },
    setInterval: (callback) => {
      intervals.set(++next, callback);
      return next;
    },
    clearInterval: (id) => intervals.delete(id),
  });
  const run = (active = true, id = owner) =>
    JSON.parse(
      JSON.stringify(
        vm.runInContext(mcpGuestPaintProgram(id, active), context),
      ),
    );
  const fire = () => {
    for (const observer of observers.filter((row) => !row.disconnected))
      observer.callback([{ target: inner.documentElement }]);
    for (const [id, callback] of [...raf]) {
      raf.delete(id);
      callback();
    }
  };
  return {
    run,
    fire,
    inner,
    outer,
    main,
    page,
    section,
    button,
    card,
    editor,
    status,
    context,
    raf,
    observers,
    intervals,
  };
}

test("PR 선택 전과 상세 화면의 여러 바탕을 비우고 읽기 받침은 한 번만 적용한다", () => {
  for (const selected of [false, true]) {
    const f = fixture(selected);
    assert.deepEqual(f.run(), { paintedDocuments: 1, opaqueSurfaces: 0 });
    const elements = [
      f.inner.body,
      f.inner.root,
      f.inner.root.children[0],
      f.main,
      f.page,
      f.section,
    ];
    for (const el of elements)
      assert.equal(
        el.style.getPropertyValue("background-color"),
        "transparent",
      );
    assert.equal(
      f.inner.documentElement.style.getPropertyValue("background-color"),
      "rgba(12, 18, 28, 0.6)",
    );
    for (const el of [f.button, f.card, f.editor])
      assert.equal(el.style.getPropertyValue("background-color"), "");
    assert.equal(f.status.style.getPropertyValue("color"), "green");
    f.run(false);
    for (const el of [...elements, f.inner.documentElement])
      assert.equal(el.style.getPropertyValue("background-color"), "");
    assert.equal(f.inner.body.style.getPropertyValue("color"), "");
    assert.equal(f.intervals.size, 0);
    assert.equal(
      f.observers.every((row) => row.disconnected),
      true,
    );
  }
});

test("CSSOM 정규화와 자기 mutation은 반복 쓰기를 만들지 않고 최신 원래 색을 복원한다", () => {
  const f = fixture(true);
  f.run();
  const elements = [f.inner.documentElement, f.inner.body, f.section];
  const writes = elements.reduce((n, el) => n + el.style.writes, 0);
  for (let i = 0; i < 4; i++) {
    f.fire();
    f.run();
  }
  assert.equal(
    elements.reduce((n, el) => n + el.style.writes, 0),
    writes,
  );
  f.section.style.setProperty("background-color", "navy", "important");
  f.fire();
  assert.equal(
    f.section.style.getPropertyValue("background-color"),
    "transparent",
  );
  f.run(false);
  assert.equal(f.section.style.getPropertyValue("background-color"), "navy");
  assert.equal(
    f.section.style.getPropertyPriority("background-color"),
    "important",
  );
});

test("다른 임베드 앱과 외부 페이지에는 원본 앱 바탕 규칙을 적용하지 않는다", () => {
  const f = fixture();
  f.main.classes = "custom-main";
  assert.deepEqual(f.run(), { paintedDocuments: 0, opaqueSurfaces: 0 });
  assert.equal(f.inner.body.style.getPropertyValue("background-color"), "");
  f.run(false);
  const external = fixture(true);
  external.context.window.location.protocol = "https:";
  assert.deepEqual(external.run(), { paintedDocuments: 0, opaqueSurfaces: 0 });
  assert.equal(external.intervals.size, 0);
});

test("늦게 로드한 iframe과 PR 전환으로 새로 붙은 전체 바탕도 갱신한다", () => {
  const f = fixture(false);
  f.outer.root.contentDocument = null;
  assert.equal(f.run().paintedDocuments, 0);
  f.outer.root.contentDocument = f.inner;
  f.outer.root.dispatchEvent(new Event("load"));
  f.fire();
  assert.equal(f.run().paintedDocuments, 1);
  f.page.style.setProperty("background-color", "black");
  f.page.classes = "@container/app-shell-detail-panel h-full bg-surface";
  f.fire();
  assert.equal(
    f.page.style.getPropertyValue("background-color"),
    "transparent",
  );
  f.run(false);
  assert.equal(f.page.style.getPropertyValue("background-color"), "black");
});

test("이전 연결의 늦은 종료는 새 연결의 바탕을 복원하지 않는다", () => {
  const f = fixture(true);
  f.run(true, "old-owner");
  f.run(true, "new-owner");
  f.run(false, "old-owner");
  assert.equal(
    f.inner.body.style.getPropertyValue("background-color"),
    "transparent",
  );
  f.run(false, "new-owner");
  assert.equal(f.inner.body.style.getPropertyValue("background-color"), "");
});

test("가장 밝은 배경에서도 본문과 보조 글자색의 대비가 유지된다", () => {
  const p = MCP_APP_READING_PAINT;
  const luminance = (rgb) =>
    rgb
      .map((value) => {
        const n = value / 255;
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
  const background = p.rgb.map((n) => n * p.opacity + 255 * (1 - p.opacity));
  const base = luminance(background);
  for (const text of [p.primary, p.secondary, p.tertiary]) {
    const rgb = [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16));
    assert.ok((luminance(rgb) + 0.05) / (base + 0.05) >= 4.5, text);
  }
});

test("호스트 연결이 끊겨 정리 요청을 못 받아도 임대가 만료되면 내부 바탕을 복원한다", () => {
  const f = fixture(true);
  f.run();
  f.context.window.__coskinMcpGuestPaint.lastSeen = Date.now() - 60_001;
  for (const callback of [...f.intervals.values()]) callback();
  assert.equal(f.inner.body.style.getPropertyValue("background-color"), "");
  assert.equal(
    f.inner.documentElement.style.getPropertyValue("background-color"),
    "",
  );
  assert.equal(f.intervals.size, 0);
  assert.equal(f.context.window.__coskinMcpGuestPaint, undefined);
});

test("the shipped renderer sends the standalone guest program, free of bundle helpers", async () => {
  const fs = await import("node:fs");
  const { default: guestSource } = await import("../dist/mcp-guest-program.js");
  const renderer = fs.readFileSync(new URL("../dist/renderer.js", import.meta.url), "utf8");
  // The renderer embeds the guest bundle as a string, not a toString() of its
  // own (keepNames-wrapped) code.
  assert.ok(renderer.includes(JSON.stringify(guestSource).slice(1, 200)));
  assert.ok(!/__name|"name",\{value/.test(guestSource));
  // The program defines nothing outside its own call in an otherwise empty world.
  const context = vm.createContext({ window: { location: { protocol: "https:", hostname: "example.com" } } });
  const result = vm.runInContext(mcpGuestPaintProgram(owner, true), context);
  assert.deepEqual({ ...result }, { paintedDocuments: 0, opaqueSurfaces: 0 });
  assert.deepEqual(Object.keys(context).sort(), ["window"]);
});
