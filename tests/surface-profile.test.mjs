import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { surfaceSummary } from "./surface-golden.mjs";

const dir = path.join(process.cwd(), "profiles/fixtures/openai.codex.desktop/26.1209");
// Recorded with the hard-coded selectors before they moved into the profile.
const golden = JSON.parse(fs.readFileSync(path.join(dir, "surfaces.golden.json"), "utf8"));

for (const name of ["dom", "feature", "panes"])
  test(`paint, page, message, greeting and mutation discovery are unchanged on the 26.1209 ${name} snapshot`, () => {
    assert.deepEqual(surfaceSummary(path.join(dir, name + ".json")), golden[name]);
  });

test("discovery modules below the adapter no longer carry Codex DOM hooks", () => {
  const codexHook = /\[data-(?:app|codex|composer|sidebar|thread|summary|new-|start-|home-|pip|dot-|message|feature|embedded|browser|file-tree)[a-z-]*|messaging-root|message-bubble|_PageSurface_|_MainContentSurface_|group\/mcp-app|group\/home-suggestion|thread-scroll-container|h-toolbar/;
  for (const file of [
    "adapter.js",
    "adapter-paint.js",
    "adapter-labels.js",
    "shell-geometry.js",
    "surface-discovery.js",
    "page-surfaces.js",
    "component-discovery.js",
    "mutation-impact.js",
    "background-view.js",
    "mcp-app-background.js",
    "mcp-guest-paint.js",
    "layers.js",
    "mode-layout.js",
    "scroll-media-policy.js",
    "locator.js",
  ]) {
    const code = fs
      .readFileSync(path.join(process.cwd(), "src/renderer", file), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    assert.equal(code.match(codexHook)?.[0] ?? null, null, file);
  }
});
