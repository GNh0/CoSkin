// Summarizes what the paint/surface discovery modules find on a DOM snapshot,
// so a refactor of where their selectors live can be checked against results
// recorded before the change (profiles/fixtures/<app>/<version>/surfaces.golden.json).
import { loadDomSnapshot } from "./dom-fixture.mjs";
import { discoverPaintSources, structuralShellPaintSources } from "../src/renderer/adapter-paint.js";
import {
  featurePageContentRoots,
  featurePagePaintSources,
  featurePageMutationNeedsDiscovery,
} from "../src/renderer/page-surfaces.js";
import { discoverMessageSurfaces } from "../src/renderer/component-discovery.js";
import { greetingElements, greetingMutationNeedsDiscovery } from "../src/renderer/background-view.js";
import { mutationNeedsDiscovery, discoveryMutationOptions } from "../src/renderer/mutation-impact.js";
import { PaintSnapshot, compatibilityMutationNeedsDiscovery } from "../src/renderer/surface-discovery.js";
import { shellPaintMutationNeedsDiscovery } from "../src/renderer/adapter-paint.js";
import { visibleMainSurfaces } from "../src/renderer/adapter.js";
import { AppCompatibility } from "../src/renderer/app-compatibility.js";

// A hotfix touching every profile-dependent path (anchors, message anchors,
// surface fixes, protection).
const hotfixed = new AppCompatibility("26.1209.1", {
  format: "coskin.app-compatibility",
  formatVersion: 1,
  id: "golden",
  appId: "openai.codex.desktop",
  minAppVersion: "26.1209",
  maxAppVersion: "26.1209.65535.65535",
  anchors: [{ tag: "div", classToken: "messaging-embedded" }],
  messageAnchors: [{ tag: "div", classToken: "message-bubble" }],
  protect: [{ attribute: "data-codex-cloud-computer" }],
  surfaceFixes: [{ locator: { attribute: "data-app-shell-surface-backing" }, clear: ["background", "shadow"] }],
}).profile;

function label(el) {
  const id = el.getAttribute?.("data-fixture-id");
  if (id) return id;
  const parts = [];
  for (let node = el; node?.parentElement; node = node.parentElement)
    parts.unshift(node.localName + ":" + node.parentElement.children.indexOf(node));
  return parts.join("/");
}
const flags = (source) =>
  Object.entries(source)
    .filter(([key, value]) => key !== "element" && value !== undefined && value !== false && !(Array.isArray(value) && !value.length))
    .map(([key, value]) => (value === true ? key : key + "=" + JSON.stringify(value)))
    .sort();
const sources = (list) => list.map((source) => [label(source.element), ...flags(source)]);

export function surfaceSummary(file) {
  const { document } = loadDomSnapshot(file);
  globalThis.getComputedStyle = (el, pseudo) => document.defaultView.getComputedStyle(el, pseudo);
  globalThis.innerWidth = document.defaultView.innerWidth;
  globalThis.innerHeight = document.defaultView.innerHeight;
  const root = document.querySelector("#root");
  const paint = (target, el) => sources(discoverPaintSources(target, el, new Map(), undefined, new PaintSnapshot()));
  const summary = {
    appBackground: paint("app.background", root),
    main: visibleMainSurfaces(document).map((el) => [label(el), paint("main.surface", el)]),
    composer: [...document.querySelectorAll("[data-codex-composer-root]")].map((el) => [label(el), paint("composer.surface", el)]),
    summaryHeaders: [...document.querySelectorAll('[data-summary-panel-variant="summary"]')].map((el) => [label(el), paint("summary.surface", el)]),
    structural: structuralShellPaintSources(root).map(label),
    featureRoots: featurePageContentRoots(document).map(label),
    featurePaint: featurePagePaintSources(document).map(label),
    messages: discoverMessageSurfaces(document, undefined, new PaintSnapshot()).map(label),
    greetings: [...greetingElements(document)].map(label),
    attributeFilter: [...discoveryMutationOptions().attributeFilter].sort(),
    hotfix: {
      appBackground: sources(discoverPaintSources("app.background", root, new Map(), hotfixed, new PaintSnapshot())),
      messages: discoverMessageSurfaces(document, hotfixed, new PaintSnapshot()).map(label),
      attributeFilter: [...discoveryMutationOptions(hotfixed).attributeFilter].sort(),
      mutations: document.body
        .descendants()
        .map((el) =>
          mutationNeedsDiscovery([{ type: "childList", target: el.parentElement, addedNodes: [el], removedNodes: [] }], hotfixed) ? "1" : "0",
        )
        .join(""),
    },
    mutations: {},
  };
  // One bit per check, for every element: added as a child, class change,
  // greeting text change, and each specialised childList check.
  for (const el of document.body.descendants()) {
    const added = { type: "childList", target: el.parentElement, addedNodes: [el], removedNodes: [] };
    const removed = { type: "childList", target: el.parentElement, addedNodes: [], removedNodes: [el] };
    const classChange = { type: "attributes", attributeName: "class", target: el, addedNodes: [], removedNodes: [] };
    const bits = [
      mutationNeedsDiscovery([added]),
      mutationNeedsDiscovery([removed]),
      mutationNeedsDiscovery([classChange]),
      greetingMutationNeedsDiscovery({ target: el }),
      featurePageMutationNeedsDiscovery(added),
      shellPaintMutationNeedsDiscovery(added),
      compatibilityMutationNeedsDiscovery(added),
    ];
    summary.mutations[label(el)] = bits.map((bit) => (bit ? "1" : "0")).join("");
  }
  return summary;
}
