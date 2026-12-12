// @ts-check
import { revisionStatus } from "../core/revision-state.ts";
import { h } from "./components.js";
import { t } from "./messages.js";

/** @typedef {import("./panel.js").Panel} Panel */
/** @param {Panel} panel */
export function revisionStatusUi(panel) {
  const { scope, contextId } = panel.scopeData();
  const key = scope === "global" ? "global" : scope + ":" + contextId;
  const binding = panel.c.summary.bindings[key];
  const status = revisionStatus(
    /** @type {string} */ (panel.selected),
    panel.baseRevision,
    !!panel.dirty,
    panel.c.summary.enabled,
    binding,
  );
  return h("small", {
    class: "revision-status",
    text: t("control." + status),
    role: "status",
  });
}

/**
 * What the detail page should say about this theme: whether it is the one in
 * use for the chosen scope, and whether the saved version is newer than that.
 */
/** @param {Panel} panel */
export function applicationState(panel) {
  if (panel.dirty) return "unsaved";
  const { scope, contextId } = panel.scopeData();
  const key = scope === "global" ? "global" : scope + ":" + contextId;
  const binding = panel.c.summary.bindings[key];
  if (!panel.c.summary.enabled || binding?.id !== panel.selected) return "notApplied";
  return binding.revision === panel.baseRevision ? "applied" : "outdated";
}
