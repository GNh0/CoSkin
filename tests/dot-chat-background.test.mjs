import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./paint-fixture.mjs";

for (const target of ["app.background", "main.surface"])
  test(`${target}: split Dot chat clears pane paint and restores it without clearing content`, () => {
    const api = fixture();
    const node = (attributes = {}, rect = api.main.rect) =>
      new api.Element("div", attributes, {}, { ...rect });
    const chat = node({ class: "messaging-root messaging-embedded" });
    chat.rect.width *= 0.58;
    const workspace = node({ class: "workspace" }, chat.rect);
    const pane = node({ class: "thread-pane" }, chat.rect);
    const bubble = node({ class: "message-bubble" }, chat.rect);
    const computer = node({ "data-dot-computer-preview": "true" });
    const cached = node({
      class: "messaging-root messaging-embedded",
      "aria-hidden": "true",
    });
    const cachedPane = node({ class: "thread-pane" });
    cached.append(cachedPane);
    api.main.append(chat, computer, cached);
    chat.append(workspace);
    workspace.append(pane);
    pane.append(bubble);
    for (const element of [pane, bubble, computer, cachedPane])
      element.style.setProperty("background-color", "rgb(24, 24, 24)");
    const decoration = api.decorate(target, target === "app.background" ? api.root : api.main);
    decoration.set({ background: { color: "#101727", opacity: 0.55 } });
    for (const element of [chat, workspace, pane])
      assert.equal(element.style.getPropertyValue("background-color"), "transparent");
    for (const element of [bubble, computer, cachedPane])
      assert.equal(element.style.getPropertyValue("background-color"), "rgb(24, 24, 24)");
    decoration.dispose();
    assert.equal(pane.style.getPropertyValue("background-color"), "rgb(24, 24, 24)");
  });
