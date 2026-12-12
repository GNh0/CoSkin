import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./paint-fixture.mjs";

test("the observed solid footer backdrop and its focus-mode parent are app paint sources without including composer controls", () => {
  const api = fixture();
  const sources = api.sources();
  assert.ok(sources.some((source) => source.element === api.backdrop));
  assert.ok(sources.some((source) => source.element === api.footer));
  for (const element of [
    api.content,
    api.composer,
    api.input,
    api.editor,
    api.send,
    api.popover,
  ])
    assert.ok(!sources.some((source) => source.element === element));
  assert.ok(
    sources.find((source) => source.element === api.header).chromeHeader,
  );
});

test("right pane background stays readable and restores exactly while the embedded computer paint is preserved", () => {
  const api = fixture();
  const pane = new api.Element("aside"),
    gutter = new api.Element("div"),
    computer = new api.Element("div");
  const bounds = {
    left: 1046,
    top: 40,
    width: 472,
    height: 800,
    right: 1518,
    bottom: 840,
  };
  pane.rect = gutter.rect = bounds;
  pane.setAttribute("data-app-shell-focus-area", "right-panel");
  gutter.setAttribute("data-app-shell-compact-page-gutter", "true");
  gutter.style.setProperty("background-color", "rgb(24, 24, 24)", "important");
  computer.rect = { ...bounds, height: 340, bottom: 380 };
  computer.setAttribute("data-codex-cloud-computer", "true");
  computer.style.setProperty("background-color", "navy");
  api.root.append(pane);
  pane.append(gutter);
  gutter.append(computer);
  const app = api.decorate();
  app.set({ background: { color: "#201c2b", opacity: 1 } });
  assert.equal(
    gutter.style.getPropertyValue("background-color"),
    "rgba(32,28,43,0.45)",
  );
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
  app.position();
  assert.equal(
    gutter.style.getPropertyValue("background-color"),
    "rgba(32,28,43,0.45)",
  );
  app.dispose();
  assert.equal(
    gutter.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    gutter.style.getPropertyPriority("background-color"),
    "important",
  );
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
});

test("the observed Dot computer wrapper clears and restores while its internal paint stays intact", () => {
  const api = fixture();
  const pane = new api.Element("aside"),
    branch = new api.Element("div"),
    sibling = new api.Element("div"),
    outer = new api.Element("div"),
    computer = new api.Element("div"),
    video = new api.Element("video");
  const bounds = {
    x: 1046,
    y: 160,
    width: 472,
    height: 763,
  };
  for (const element of [pane, branch, sibling, outer, computer])
    element.rect = bounds;
  pane.setAttribute("data-app-shell-focus-area", "right-panel");
  computer.setAttribute("data-codex-cloud-computer", "true");
  outer.style.setProperty("background-color", "rgb(24, 24, 24)", "important");
  computer.style.setProperty("background-color", "navy");
  video.rect = { ...bounds, height: 330, bottom: 490 };
  video.style.setProperty("background-color", "black");
  api.root.append(pane);
  pane.append(branch, sibling);
  branch.append(outer);
  outer.append(computer);
  computer.append(video);
  const app = api.decorate();
  app.set({ background: { color: "#201c2b", opacity: 1 } });
  assert.equal(outer.style.getPropertyValue("background-color"), "transparent");
  app.position();
  assert.equal(outer.style.getPropertyValue("background-color"), "transparent");
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
  assert.equal(video.style.getPropertyValue("background-color"), "black");
  app.dispose();
  assert.equal(
    outer.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    outer.style.getPropertyPriority("background-color"),
    "important",
  );
  assert.equal(computer.style.getPropertyValue("background-color"), "navy");
});

test("solid footer clearing requires native timeline, direct composer sibling and an empty noninteractive mask", () => {
  for (const mutate of [
    (api) => api.timeline.removeAttribute("data-app-action-timeline-scroll"),
    (api) => api.content.removeAttribute("data-pip-obstacle"),
    (api) => api.input.removeAttribute("data-composer-layout"),
    (api) => api.backdrop.append(new api.Element("button")),
    (api) => api.backdrop.append(new api.Element("span")),
    (api) => {
      api.backdrop.content = "visible content";
    },
    (api) => api.backdrop.setAttribute("role", "tooltip"),
    (api) => api.backdrop.setAttribute("popover", ""),
    (api) => {
      api.backdrop.computed.pointerEvents = "auto";
    },
    (api) => {
      api.backdrop.computed.position = "relative";
    },
    (api) => {
      api.footer.computed.position = "relative";
    },
    (api) => {
      api.footer.computed.pointerEvents = "auto";
    },
    (api) => {
      api.backdrop.rect.width = 0;
    },
    (api) => {
      api.backdrop.isConnected = false;
    },
    (api) => api.footer.setAttribute("data-coskin-ui", ""),
    (api) => api.footer.setAttribute("role", "dialog"),
    (api) => {
      api.input.remove();
      api.popover.append(api.input);
    },
  ]) {
    const api = fixture();
    mutate(api);
    assert.ok(!api.sources().some((source) => source.element === api.backdrop));
  }
});

test("the native composer-body marker also qualifies without depending on surface utility classes", () => {
  const api = fixture();
  api.input.removeAttribute("data-composer-layout");
  api.input.removeAttribute("data-composer-surface-variant");
  api.input.setAttribute("data-composer-body", "");
  for (const element of [api.footer, api.backdrop])
    assert.ok(api.sources().some((source) => source.element === element));
});

test("composer-only and main-only theme paint never clear the new solid footer or its parent", () => {
  const api = fixture();
  for (const target of ["composer.surface", "main.surface", "sidebar.surface"])
    for (const element of [api.footer, api.backdrop])
      assert.ok(
        !api.sources(target).some((source) => source.element === element),
      );
  const composer = api.decorate("composer.surface", api.composer);
  composer.set({ background: { color: "#201c2b" } });
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  composer.dispose();
});

test("real Decoration clears only with an app background and restores original fills, priorities and top protection on disable/dispose", () => {
  const api = fixture();
  const app = api.decorate();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  app.set({ background: { color: "#201c2b", opacity: 1 } });
  for (const element of [api.footer, api.backdrop]) {
    assert.equal(
      element.style.getPropertyValue("background-color"),
      "transparent",
    );
    assert.equal(
      element.style.getPropertyPriority("background-color"),
      "important",
    );
  }
  assert.match(
    api.header.style.getPropertyValue("background-color"),
    /0\.96\)$/,
  );
  for (const [element, color] of [
    [api.input, "rgb(32, 28, 43)"],
    [api.send, "white"],
    [api.popover, "gray"],
  ])
    assert.equal(element.style.getPropertyValue("background-color"), color);
  app.set({ background: null });
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    api.backdrop.style.getPropertyPriority("background-color"),
    "important",
  );
  assert.equal(
    api.footer.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(api.footer.style.getPropertyPriority("background-color"), "");
  app.set({ background: { color: "#241d31" } });
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "transparent",
  );
  app.dispose();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    api.footer.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(api.header.style.getPropertyValue("background-color"), "");
});

test("Goal fixed-content and reserved-followup variants keep the mask clear and leave progress/status surfaces intact", () => {
  const api = fixture();
  const app = api.decorate();
  app.set({ background: { color: "#201c2b" } });
  const goal = new api.Element("div", { "data-in-progress-fixed-content": "" });
  goal.style.setProperty("background-color", "rgb(38, 38, 38)");
  goal.append(new api.Element("button"));
  api.content.prepend(goal);
  api.backdrop.rect.y = 777;
  api.backdrop.rect.height = 146;
  app.position();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "transparent",
  );
  assert.equal(
    goal.style.getPropertyValue("background-color"),
    "rgb(38, 38, 38)",
  );
  const reserved = new api.Element("div", {
    "data-conversation-followup-reserved-hidden": "true",
  });
  api.content.prepend(reserved);
  api.backdrop.rect.y = 833;
  api.backdrop.rect.height = 90;
  app.position();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "transparent",
  );
  goal.remove();
  reserved.remove();
  app.position();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "transparent",
  );
  app.dispose();
  assert.equal(
    api.backdrop.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    goal.style.getPropertyValue("background-color"),
    "rgb(38, 38, 38)",
  );
});

test("focus-mode stylesheet paint appearing after activation stays clear and restores without creating an original inline style", () => {
  const api = fixture();
  api.footer.style.removeProperty("background-color");
  api.footer.computed.backgroundColor = "transparent";
  const app = api.decorate();
  app.set({ background: { color: "#201c2b" } });
  api.footer.computed.backgroundColor = "rgb(24, 24, 24)";
  app.position();
  assert.equal(
    api.footer.style.getPropertyValue("background-color"),
    "transparent",
  );
  app.set({ background: null });
  assert.equal(api.footer.style.getPropertyValue("background-color"), "");
  assert.equal(api.footer.style.getPropertyPriority("background-color"), "");
  app.dispose();
});

test("replaced or no longer qualified solid nodes release ownership and refresh discovers the new footer mask", () => {
  const api = fixture();
  const app = api.decorate();
  app.set({ background: { color: "#201c2b" } });
  const old = api.backdrop;
  old.remove();
  const replacement = new api.Element(
    "div",
    {},
    {
      position: "absolute",
      pointerEvents: "none",
      backgroundColor: "rgb(28, 28, 28)",
    },
  );
  replacement.style.setProperty("background-color", "rgb(28, 28, 28)");
  api.footer.prepend(replacement);
  app.position();
  assert.equal(
    old.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  assert.equal(
    replacement.style.getPropertyValue("background-color"),
    "transparent",
  );
  api.input.removeAttribute("data-composer-layout");
  app.position();
  assert.equal(
    replacement.style.getPropertyValue("background-color"),
    "rgb(28, 28, 28)",
  );
  assert.equal(
    api.footer.style.getPropertyValue("background-color"),
    "rgb(24, 24, 24)",
  );
  app.dispose();
});

test("the pre-existing footer gradient remains cleared and retained for both app and main paint", () => {
  const api = fixture();
  api.backdrop.computed.backgroundImage =
    "linear-gradient(rgb(24, 24, 24), transparent)";
  for (const target of ["app.background", "main.surface"]) {
    const source = api
      .sources(target)
      .find((item) => item.element === api.backdrop);
    assert.equal(source.clearImage, true);
    const retained = new Map([[api.backdrop, source]]);
    api.backdrop.style.setProperty("background-image", "none", "important");
    assert.ok(
      api
        .sources(target, retained)
        .some((item) => item.element === api.backdrop),
    );
    api.backdrop.style.removeProperty("background-image");
  }
});

test("the Codex 26.1209 opaque main-pane backing is cleared for the app background only", () => {
  const api = fixture();
  const backing = new api.Element(
    "div",
    { "data-app-shell-surface-backing": "true" },
    { backgroundColor: "rgb(33, 33, 35)", pointerEvents: "none", position: "absolute" },
    { x: 353, y: 36, width: 1339, height: 1154 },
  );
  api.root.append(backing);
  assert.ok(api.sources("app.background").some((source) => source.element === backing));
  assert.ok(!api.sources("composer.surface").some((source) => source.element === backing));
});

test("Codex 26.1209 pane headers marked as titlebars are cleared instead of painted as window chrome", () => {
  const api = fixture();
  const pane = new api.Element(
    "header",
    { "data-app-shell-titlebar": "true" },
    { backgroundColor: "transparent" },
    { x: 353, y: 36, width: 1339, height: 46 },
  );
  api.root.append(pane);
  const source = api.sources().find((candidate) => candidate.element === pane);
  assert.ok(source);
  assert.equal(source.chromeHeader, undefined);
  assert.equal(source.chromeText, true);
  assert.ok(api.sources().find((candidate) => candidate.element === api.header).chromeHeader);
});

test("the Codex 26.1209 header fade gradient is cleared, image included", () => {
  const api = fixture();
  const fade = new api.Element(
    "div",
    { "data-app-shell-fade": "true" },
    { backgroundImage: "linear-gradient(rgb(234, 241, 251), transparent)", pointerEvents: "none", position: "absolute" },
    { x: 354, y: 82, width: 1338, height: 40 },
  );
  api.root.append(fade);
  const source = api.sources().find((candidate) => candidate.element === fade);
  assert.ok(source);
  assert.equal(source.clearImage, true);
});

test("an unmarked profile-header fade at the top of the main surface is cleared, its avatar kept", () => {
  const api = fixture();
  const fade = new api.Element(
    "div",
    { class: "header-x pointer-events-none z-20" },
    { backgroundImage: "linear-gradient(rgb(234, 241, 251), transparent)", pointerEvents: "none", position: "absolute" },
    { x: 365, y: 82, width: 678, height: 144 },
  );
  const avatar = new api.Element("div", { class: "pointer-events-none" }, { backgroundImage: "url(pet.png)" }, { x: 600, y: 73, width: 66, height: 72 });
  const lower = new api.Element(
    "div",
    { class: "pointer-events-none" },
    { backgroundImage: "linear-gradient(transparent, black)", pointerEvents: "none", position: "absolute" },
    { x: 365, y: 600, width: 678, height: 100 },
  );
  fade.append(avatar);
  api.main.append(fade, lower);
  const sources = api.sources("app.background");
  assert.equal(sources.find((candidate) => candidate.element === fade)?.clearImage, true);
  assert.ok(!sources.some((candidate) => candidate.element === avatar));
  assert.ok(!sources.some((candidate) => candidate.element === lower));
  assert.ok(!api.sources("composer.surface").some((candidate) => candidate.element === fade));
});
