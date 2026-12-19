// @ts-check
import { t } from "./messages.js";
import { busyImage, h, iconButton, withIcon } from "./components.js";
import { detailList } from "./detail-navigation.js";
import { explorerIcon, attachThemeDrag } from "./library-explorer.js";
import { favoriteButton } from "./library-organization.js";
import { mediaBadge } from "./theme-media-info.js";
import { mountPreview } from "./previews.js";

/** @typedef {import("./panel.js").Panel} Panel */
/** @typedef {import("../core/contracts.ts").LibraryEntry} Entry */
/** @typedef {import("../core/library-filter.js").LibraryLabels} Labels */

export const themeFacets = /** @type {const} */ ([
  ["character", "characterLabel"], ["skin", "skinLabel"], ["type", "themeTypeLabel"],
]);

/** @param {Labels} labels @param {string} group @param {string[]} tags */
function descriptions(labels, group, tags) {
  const rows = themeFacets
    .filter(([key]) => labels[key].length)
    .map(([key, message]) => h("span", { text: t(message) + ": " + labels[key].join(" · ") }));
  const chips = tags.slice(0, 3).map(text => h("span", { text }));
  if (group) chips.unshift(h("span", { class: "group-chip", text: group }));
  if (tags.length > 3) chips.push(h("span", { text: "+" + (tags.length - 3) }));
  return [h("div", { class: "theme-labels" }, rows), h("div", { class: "theme-chips" }, chips)];
}

/**
 * @param {Panel} panel @param {string} id @param {string} name
 * @param {Set<string>} selection
 */
function selectionBox(panel, id, name, selection) {
  const title = t("selectTheme", { name });
  const check = h("input", { type: "checkbox", "aria-label": title, "data-library-focus": "select-" + id });
  check.checked = selection.has(id);
  check.disabled = !!panel.busy;
  check.onchange = () => {
    if (check.checked) selection.add(id);
    else selection.delete(id);
    panel.libraryFocus = "select-" + id;
    panel.render();
  };
  return h("label", { class: "card-selection", title }, [check]);
}

/**
 * Resolve scope and navigation once per page. List rows need no preview or action controls.
 * @param {Panel} panel
 * @param {import("../core/library-explorer.js").ExplorerContents<Entry>} model
 * @param {number} pageSize
 * @param {import("./library-types.js").Organization} data
 * @param {import("../core/library-filter.js").LibraryIndex} catalog
 * @param {Set<string>} selection
 */
export function themeCards(panel, model, pageSize, data, catalog, selection) {
  const navigation = detailList(model, pageSize);
  const { scope, contextId } = panel.scopeData();
  const key = scope === "global" ? scope : scope + ":" + contextId;
  const { enabled, bindings } = panel.c.summary;
  const activeId = enabled && bindings[key]?.id;
  const preview = panel.libraryDisplay !== "list";
  const tree = panel.libraryView === "tree";

  /** @param {HTMLElement} grid @param {import("../core/library-explorer.js").ExplorerThemeItem<Entry>} item */
  return (grid, { id, entry: { name, revision }, depth }) => {
    const applied = activeId === id;
    const swatches = preview ? h("span", { class: "theme-swatches", "aria-hidden": "true" }) : undefined;
    const thumbnail = preview ? busyImage() : explorerIcon();
    const media = preview ? mediaBadge(panel, id, revision) : null;
    const metadata = data.themes[id];
    const group = metadata?.groupId && data.groups[metadata.groupId];
    const labels = /** @type {Labels} */ (catalog.labels.get(id));
    /** @param {"apply" | "preview" | "detail"} action */
    const open = action => async () => {
      if (!await panel.load(id)) return;
      if (action === "apply") return panel.apply();
      panel.detailNavigation = navigation;
      if (action === "preview") panel.startPreview();
      else panel.detail = true;
    };
    const body = h("button", {
      type: "button", class: "card-body", "aria-label": t("detail", { name }),
      "data-explorer-item": id, "data-library-focus": "theme-" + id,
      onclick: panel.action(open("detail")),
    }, [
      thumbnail,
      h("div", { class: "card-info" }, [
        swatches ? h("div", { class: "card-title" }, [h("h3", { text: name }), swatches]) : h("h3", { text: name }),
        ...(media ? [media.element] : []),
        ...(applied || !preview ? [h("span", { class: "muted", text: applied ? t("applied") : labels.type.join(" · ") || t("skin") })] : []),
        ...(preview ? descriptions(labels, group || "", metadata?.tags || []) : []),
      ]),
    ]);
    const card = h("article", {
      class: "skin-card" + (!preview ? " explorer-row" : tree ? " explorer-tree-card" : ""),
      "aria-selected": String(panel.selected === id),
      "data-batch-selected": String(selection.has(id)),
      ...(tree ? { role: "treeitem", "aria-level": depth + 1 } : {}),
    }, [favoriteButton(panel, id, name), body]);
    if (tree) card.style.paddingInlineStart = Math.min(depth, 12) * 14 + "px";
    attachThemeDrag(panel, card, id);
    if (panel.librarySelectionMode) card.prepend(selectionBox(panel, id, name, selection));
    if (preview) {
      const apply = panel.button(t("apply"), open("apply"));
      apply.className = applied ? "secondary" : "primary";
      const play = panel.button(t("preview"), open("preview"));
      const remove = iconButton(panel, "trash", name + " · " + t("delete"), () => panel.deleteConfirm = id);
      card.append(h("div", { class: "card-actions" }, [apply, withIcon(play, "play"), remove]));
    }
    grid.append(card);
    if (media) mountPreview(panel, /** @type {HTMLElement} */ (thumbnail), id, revision, 640, { onVisible: media.load, swatches });
  };
}
