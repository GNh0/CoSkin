import test from "node:test";
import assert from "node:assert/strict";
import { McpAppBackground } from "../src/renderer/mcp-app-background.js";

const nativeUrl =
  "codex-sandbox://mcp-app-8a4345cf64ab3e51bd703efe21dea2b3fa44588a6a4626d1.web-sandbox.oaiusercontent.com/";
const hostSelector = '[class~="group/mcp-app"]';
function style() {
  const values = new Map();
  return {
    writes: 0,
    getPropertyValue: (name) => values.get(name)?.value || "",
    getPropertyPriority: (name) => values.get(name)?.priority || "",
    setProperty(name, value, priority = "") {
      values.set(name, { value, priority });
      this.writes++;
    },
    removeProperty(name) {
      values.delete(name);
      this.writes++;
    },
  };
}
function fixture() {
  const observers = [];
  const document = {
    createElement: () => ({ style: style() }),
    // The app portal is a sibling of #root, never a descendant of it.
    root: { querySelectorAll: () => [] },
    portals: [],
    querySelectorAll: () => document.portals.filter((host) => host.isConnected),
    defaultView: {
      getComputedStyle: (element) => ({
        position: element.position,
        backgroundColor: element.style.getPropertyValue("background-color"),
      }),
      MutationObserver: class {
        constructor(callback) {
          this.callback = callback;
          this.disconnected = false;
          observers.push(this);
        }
        observe() {}
        disconnect() {
          this.disconnected = true;
        }
      },
    },
  };
  function element(tag) {
    const node = new EventTarget();
    Object.assign(node, {
      tagName: tag,
      ownerDocument: document,
      isConnected: true,
      style: style(),
      position: "fixed",
      rect: { left: 403, top: 44, width: 1340, height: 1061 },
      getBoundingClientRect() {
        return this.rect;
      },
      closest(selector) {
        if (selector === hostSelector) return this.host || this;
        return this.protected || this.host?.protected ? this : null;
      },
    });
    node.style.setProperty("background-color", "rgb(24, 24, 24)");
    return node;
  }
  const host = element("DIV");
  const view = element("WEBVIEW");
  view.host = host;
  view.url = nativeUrl;
  view.executeJavaScript = async () => ({
    paintedDocuments: 0,
    opaqueSurfaces: 0,
  });
  view.getURL = () => {
    if (!view.url) throw Error("Guest not ready");
    return view.url;
  };
  host.querySelectorAll = () => [view];
  document.portals.push(host);
  const paint = new McpAppBackground(document);
  return { document, host, view, paint, observers };
}

test("body에 별도로 붙은 전체 화면 MCP 웹뷰의 두 바탕을 테마에 연결한다", () => {
  const { document, host, view, paint } = fixture();
  assert.equal(document.root.querySelectorAll(hostSelector).length, 0);
  paint.refresh(false);
  assert.equal(
    view.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  paint.refresh(true);
  for (const element of [host, view]) {
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "transparent",
    );
    assert.equal(
      element.style.getPropertyPriority("background-color"),
      "important",
    );
  }
  assert.equal(paint.diagnostics().paintedWebviews, 1);
  assert.equal(paint.diagnostics().opaqueHostSurfaces, 0);
  paint.dispose();
  for (const element of [host, view]) {
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "rgb(24, 24, 24)",
    );
    assert.equal(element.style.getPropertyPriority("background-color"), "");
  }
});

test("외부 브라우저, 모양이 비슷한 주소, 작은 임베드와 대화상자는 바꾸지 않는다", () => {
  for (const url of [
    "http://127.0.0.1:4283/",
    "https://mcp-app-8a4345.web-sandbox.oaiusercontent.com/",
    "codex-sandbox://mcp-app-8a4345.web-sandbox.oaiusercontent.com.evil.test/",
    "codex-sandbox://user@mcp-app-8a4345.web-sandbox.oaiusercontent.com/",
    "codex-sandbox://mcp-app-8a4345.web-sandbox.oaiusercontent.com:443/",
  ]) {
    const { host, view, paint } = fixture();
    view.url = url;
    paint.refresh(true);
    assert.equal(paint.paint.size, 0, url);
    assert.equal(
      host.style.getPropertyValue("background-color"),
      "rgb(24, 24, 24)",
    );
    paint.dispose();
  }
  for (const change of [
    (host) => {
      host.position = "relative";
    },
    (host) => {
      host.rect.width = 120;
    },
    (host) => {
      host.protected = true;
    },
    (host, view) => {
      view.rect = { ...view.rect, width: 300 };
    },
  ]) {
    const { host, view, paint } = fixture();
    change(host, view);
    paint.refresh(true);
    assert.equal(paint.paint.size, 0);
    assert.equal(
      view.style.getPropertyValue("background-color"),
      "rgb(24, 24, 24)",
    );
    paint.dispose();
  }
});

test("앱이 다시 쓴 바탕은 재적용하며 종료할 때 최신 원래 색과 우선순위를 복원한다", () => {
  const { host, view, paint, observers } = fixture();
  paint.refresh(true);
  host.style.setProperty("background-color", "navy", "important");
  view.style.setProperty("background-color", "rgb(30, 30, 30)");
  observers[0].callback();
  assert.equal(view.style.getPropertyValue("background-color"), "transparent");
  const writes = host.style.writes + view.style.writes;
  observers[0].callback();
  assert.equal(host.style.writes + view.style.writes, writes);
  paint.refresh(false);
  assert.equal(host.style.getPropertyValue("background-color"), "navy");
  assert.equal(host.style.getPropertyPriority("background-color"), "important");
  assert.equal(
    view.style.getPropertyValue("background-color"),
    "rgb(30, 30, 30)",
  );
  assert.equal(view.style.getPropertyPriority("background-color"), "");
  assert.equal(observers[0].disconnected, true);
});

test("늦게 준비된 MCP는 연결하고 외부 주소 전환과 화면 제거 때 즉시 복원한다", () => {
  const { document, host, view, paint, observers } = fixture();
  view.url = null;
  paint.refresh(true);
  assert.equal(paint.paint.size, 0);
  view.url = nativeUrl;
  view.dispatchEvent(new Event("dom-ready"));
  assert.equal(paint.paint.size, 1);
  view.url = "https://example.com/";
  view.dispatchEvent(new Event("did-navigate"));
  assert.equal(paint.paint.size, 0);
  assert.equal(
    view.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  view.url = nativeUrl;
  view.dispatchEvent(new Event("dom-ready"));
  assert.equal(paint.paint.size, 1);
  host.isConnected = false;
  document.portals = [];
  paint.refresh(true);
  assert.equal(paint.paint.size, 0);
  assert.equal(observers[0].disconnected, true);
  assert.equal(
    host.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  host.isConnected = true;
  view.dispatchEvent(new Event("dom-ready"));
  assert.equal(paint.paint.size, 0);
  paint.dispose();
});

test("꺼지거나 종료된 테마는 늦은 웹뷰 이벤트로 재적용되지 않는다", () => {
  const { view, paint, observers } = fixture();
  paint.refresh(true);
  paint.dispose();
  assert.equal(paint.watching.size, 0);
  view.dispatchEvent(new Event("dom-ready"));
  observers[0].callback();
  paint.refresh(true);
  assert.equal(
    view.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(paint.paint.size, 0);
});

test("정상 종료는 진행 중인 게스트 적용이 끝난 뒤 복원까지 기다린다", async () => {
  const { view, host, paint } = fixture();
  let finishEnable;
  const gate = new Promise((resolve) => {
    finishEnable = resolve;
  });
  let active = false,
    calls = 0;
  view.executeJavaScript = async (program) => {
    calls++;
    const options = JSON.parse(
      program.slice(program.lastIndexOf(")({") + 2, -1),
    );
    if (options.active) await gate;
    active = options.active;
    return { paintedDocuments: active ? 1 : 0, opaqueSurfaces: 0 };
  };
  paint.refresh(true);
  await Promise.resolve();
  const cleanup = paint.dispose();
  assert.equal(
    host.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  finishEnable();
  await cleanup;
  assert.equal(active, false);
  assert.equal(calls, 2);
  assert.equal(paint.guests.size, 0);
});

test("빠른 켜기·끄기 전환에서 오래된 대기 적용은 최종 상태를 덮지 않는다", async () => {
  const { view, paint } = fixture();
  let calls = 0;
  view.executeJavaScript = async () => {
    calls++;
    return { paintedDocuments: 1, opaqueSurfaces: 0 };
  };
  paint.refresh(true);
  const cleanup = paint.dispose();
  await cleanup;
  assert.equal(calls, 1);
  assert.equal(paint.guests.size, 0);
});
