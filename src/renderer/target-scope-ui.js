// @ts-check
import { moveTargetState } from "../core/target-scope.ts";
import { h } from "./components.js";
import { t } from "./messages.js";

/** @typedef {import("./panel.js").Panel} Panel */
/** @param {Panel} panel */
export function targetScopeUi(panel) {
  if (!["sidebar.project-row", "sidebar.thread-row"].includes(/** @type {string} */ (panel.target)))
    return null;
  const item = panel.pickedItem || panel.targetItem;
  if (!item) return null;
  const project = panel.target === "sidebar.project-row";
  const select = h("select", { "aria-label": t("control.targetScope") });
  for (const [value, key] of [
    ["one", project ? "thisProject" : "thisChat"],
    ["all", project ? "allProjects" : "allChats"],
  ])
    select.append(h("option", { value, text: t("control." + key) }));
  select.value = panel.targetItem ? "one" : "all";
  /** @param {boolean} all */
  const switchScope = (all) => {
    const before = {
      target: panel.target,
      targetItem: panel.targetItem,
      pickedItem: panel.pickedItem,
      targetTitle: panel.targetTitle,
    };
    panel.change(
      () =>
        moveTargetState(
          panel.doc,
          panel.profile,
          /** @type {string} */ (panel.target),
          item,
          panel.state || "base",
          all,
        ),
      { clearAllExceptions: false },
    );
    // `change` has just recorded the snapshot this undo entry belongs to.
    panel.scopeUndo.set(/** @type {import("../core/contracts.ts").ThemeDocument} */ (panel.history.at(-1)), before);
    panel.targetItem = all ? null : item;
    panel.scopeUndo.set(panel.doc, { ...before, targetItem: panel.targetItem });
    panel.c.render();
    panel.render();
  };
  select.onchange = () => switchScope(select.value === "all");
  const root = h("div", { class: "target-scope" }, [select]);
  const existing = panel.doc.localOverrides?.[panel.profile]?.find(
    (rule) => rule.target === panel.target && rule.item === item,
  )?.states[panel.state || "base"];
  if (!panel.targetItem && existing) {
    const detail = h("details", { class: "individual-differences" }, [
      h("summary", { text: t("control.individualDifference") }),
    ]);
    detail.append(
      h("small", { text: t("control.existingIndividual") }),
      panel.button(t("control.promoteExisting"), () => switchScope(true)),
    );
    root.append(detail);
  }
  return root;
}
