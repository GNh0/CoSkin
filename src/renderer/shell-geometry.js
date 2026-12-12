// @ts-check
import { latestAppProfile } from "./app-profiles.js";
import { Locator, stepSelector } from "./locator.js";

const defaultProfile = latestAppProfile("openai.codex.desktop");
export const legacyRailSelector = stepSelector(
  /** @type {import("./locator.js").LocatorStep} */ (defaultProfile.anchors["navigation.rail"].chain[0]),
);

/**
 * Top of the app content below the window title bar (rail in older Codex, the sidebar nav since 26.1209).
 * @param {ParentNode} document
 * @param {Locator} [locator]
 */
export function contentTopOf(
  document,
  locator = new Locator(document, defaultProfile),
) {
  const lookup = { record: false };
  const anchor =
    locator.first("navigation.rail", lookup) ||
    locator.first("sidebar.nav", lookup) ||
    locator.first("workspace.row", lookup);
  return anchor?.getBoundingClientRect().top ?? 0;
}
