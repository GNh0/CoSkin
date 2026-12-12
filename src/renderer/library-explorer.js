// @ts-check
import { h, icon } from "./components.js";
import { t } from "./messages.js";
import {
  navigateExplorer,
  traverseExplorer,
} from "../core/library-explorer.js";
import {
  organization,
  openGroupManager,
  writeOrganizationBatch,
} from "./library-organization.js";

/** @typedef {import("./panel.js").Panel} Panel */
/** @typedef {import("../core/library-explorer.js").ExplorerFolderItem} ExplorerFolderItem */

export const themeDragMime = "application/x-coskin-library-themes";
/** @param {import("./library-types.js").LibraryPanel} panel */
const blocked = (panel) =>
  !!(panel.busy || panel.externalApplying || panel.c.externalApplying);

export function explorerIcon(folder = false) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 48 40",
    "aria-hidden": "true",
    class: folder ? "explorer-folder-icon" : "explorer-file-icon",
  }))
    svg.setAttribute(key, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    folder
      ? "M3 8h15l5 5h22v22H3zM3 8V4h16l5 5h21v4"
      : "M12 2h18l9 9v27H12zM30 2v10h9M18 20h15M18 26h15",
  );
  path.setAttribute("fill", folder ? "currentColor" : "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  svg.append(path);
  return svg;
}

/**
 * @param {Panel} panel
 * @param {import("../core/library-explorer.js").ExplorerContents<unknown>} model
 */
export function explorerToolbar(panel, model) {
  const bar = h("div", { class: "explorer-toolbar" });
  /**
   * @param {string} label
   * @param {string} key
   * @param {() => void} run
   * @param {Parameters<typeof icon>[0] | null} [iconName]
   */
  const button = (label, key, run, disabled = false, iconName = null) => {
    const result = h("button", {
      type: "button",
      text: label,
      "data-library-focus": key,
      onclick: () => {
        if (!blocked(panel)) run();
      },
    });
    if (iconName) {
      result.textContent = "";
      result.append(icon(iconName));
      result.className = "icon-button";
      result.setAttribute("aria-label", label);
      result.title = label;
    }
    result.disabled = blocked(panel) || disabled;
    return result;
  };
  const navigation = h(
    "nav",
    { class: "explorer-navigation", "aria-label": t("explorerNavigation") },
    [
      button(
        t("explorerBack"),
        "explorer-back",
        () => traverseExplorer(panel, "back"),
        !panel.explorerBack?.length,
        "back",
      ),
      button(
        t("explorerForward"),
        "explorer-forward",
        () => traverseExplorer(panel, "forward"),
        !panel.explorerForward?.length,
        "forward",
      ),
      button(
        t("explorerUp"),
        "explorer-up",
        () =>
          navigateExplorer(panel, model.index.parents[model.location] || ""),
        !model.location,
        "up",
      ),
    ],
  );
  const path = h("nav", {
    class: "explorer-breadcrumbs",
    "aria-label": t("explorerPath"),
  });
  const trail = [];
  for (
    let id = Object.hasOwn(organization(panel).groups, model.location)
      ? model.location
      : null;
    id;
    id = model.index.parents[id]
  )
    trail.unshift(id);
  const locations = [
    ["", t("explorerHome")],
    ...trail.map((id) => [id, organization(panel).groups[id]]),
  ];
  if (model.location === "all" || model.location === "ungrouped")
    locations.push([
      model.location,
      t(model.location === "all" ? "allGroups" : "ungrouped"),
    ]);
  for (const [id, name] of locations) {
    const current = id === model.location;
    const crumb = button(
      name,
      current ? "explorer-path" : "explorer-crumb-" + (id || "root"),
      () => navigateExplorer(panel, id),
    );
    if (current) crumb.setAttribute("aria-current", "page");
    path.append(crumb);
  }
  const views = h("div", {
    class: "explorer-views",
    role: "group",
    "aria-label": t("explorerView"),
  });
  for (const [value, label] of [
    ["folders", "explorerFolderView"],
    ["tree", "explorerTreeView"],
  ]) {
    const control = button(
      t(label),
      "explorer-view-" + value,
      () => {
        panel.libraryView = value;
        panel.libraryFocus = "explorer-view-" + value;
        panel.render();
      },
      false,
      value === "folders" ? "folder" : "tree",
    );
    control.setAttribute("aria-pressed", String(panel.libraryView === value));
    views.append(control);
  }
  const display = h("div", {
    class: "explorer-views",
    role: "group",
    "aria-label": t("explorerDisplay"),
  });
  for (const [value, label] of [
    ["preview", "explorerPreview"],
    ["list", "explorerList"],
  ]) {
    const control = button(
      t(label),
      "explorer-display-" + value,
      () => {
        panel.libraryDisplay = value;
        panel.libraryFocus = "explorer-display-" + value;
        panel.render();
      },
      false,
      value === "preview" ? "grid" : "list",
    );
    control.setAttribute(
      "aria-pressed",
      String(panel.libraryDisplay === value),
    );
    display.append(control);
  }
  const sidebar = button(
    t("explorerSidebar"),
    "explorer-sidebar",
    () => {
      panel.explorerSidebarOpen = panel.explorerSidebarOpen === false;
      panel.libraryFocus = "explorer-sidebar";
      panel.render();
    },
    false,
    "sidebar",
  );
  sidebar.setAttribute(
    "aria-expanded",
    String(panel.explorerSidebarOpen !== false),
  );
  const include = h("input", {
    type: "checkbox",
    "aria-label": t("includeSubfolders"),
  });
  include.checked = !!panel.folderIncludeChildren;
  include.disabled =
    blocked(panel) ||
    !Object.hasOwn(organization(panel).groups, model.location);
  include.onchange = () => {
    if (blocked(panel)) return;
    panel.folderIncludeChildren = include.checked;
    panel.page = 0;
    panel.libraryScrollTop = 0;
    panel.render();
  };
  const create = button(
    t("newGroup"),
    "explorer-create-folder",
    () => {
      openGroupManager(panel, {
        create: true,
        parent: model.location,
        returnFocus: "explorer-create-folder",
      });
      panel.render();
    },
    model.location === "all" || model.location === "ungrouped",
  );
  create.prepend(icon("plus"));
  const viewMenu = h("details", { class: "explorer-view-menu" });
  viewMenu.open = !!panel.libraryViewOptionsOpen;
  const viewSummary = h(
    "summary",
    {
      "aria-label": t("explorerDisplay"),
      "data-library-focus": "explorer-display-menu",
    },
    [icon(panel.libraryDisplay === "list" ? "list" : "grid")],
  );
  viewMenu.append(
    viewSummary,
    h("div", { class: "explorer-view-panel" }, [
      h("span", { class: "muted", text: t("explorerView") }),
      views,
      h("span", { class: "muted", text: t("explorerDisplay") }),
      display,
      h("label", { class: "folder-include" }, [
        include,
        h("span", { text: t("includeSubfolders") }),
      ]),
    ]),
  );
  viewMenu.addEventListener("toggle", () => {
    panel.libraryViewOptionsOpen = viewMenu.open;
  });
  viewMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    viewMenu.open = panel.libraryViewOptionsOpen = false;
    viewSummary.focus();
    event.preventDefault();
  });
  /** @param {Event} event */
  const dismissView = (event) => {
    if (viewMenu.open && !event.composedPath?.().includes(viewMenu))
      viewMenu.open = false;
  };
  if (document.addEventListener) {
    document.addEventListener("pointerdown", dismissView);
    panel.pageResources.push(() =>
      document.removeEventListener("pointerdown", dismissView),
    );
  }
  bar.append(
    navigation,
    path,
    h("div", { class: "explorer-view-controls" }, [viewMenu, sidebar, create]),
  );
  navigation.addEventListener("keydown", (event) => {
    if (!event.altKey || blocked(panel)) return;
    if (event.key === "ArrowLeft") traverseExplorer(panel, "back");
    else if (event.key === "ArrowRight") traverseExplorer(panel, "forward");
    else if (event.key === "ArrowUp")
      navigateExplorer(panel, model.index.parents[model.location] || "");
    else return;
    event.preventDefault();
  });
  return bar;
}

// aria-selected is only valid on tree items; cards elsewhere mark the
// selection with aria-current and style it through data-selected.
/**
 * @param {Element} card
 * @param {boolean} selected
 */
function setFolderSelected(card, selected) {
  card.setAttribute("data-selected", String(selected));
  if (card.getAttribute("role") === "treeitem")
    card.setAttribute("aria-selected", String(selected));
  else if (selected) card.setAttribute("aria-current", "true");
  else card.removeAttribute("aria-current");
}

/**
 * @param {Panel} panel
 * @param {string} id
 */
function selectFolder(panel, id) {
  panel.explorerSelectedFolder = id;
  // Keep the same DOM node for the second click so real browser dblclick fires.
  for (const card of panel.shadow.querySelectorAll("[data-explorer-folder]"))
    setFolderSelected(card, card.getAttribute("data-explorer-folder") === id);
}

/**
 * @param {Panel} panel
 * @param {ExplorerFolderItem} item
 */
export function explorerFolder(panel, item) {
  const tree = panel.libraryView === "tree";
  const row = panel.libraryDisplay === "list" || tree;
  const card = h("article", {
    class: "folder-card" + (row ? " explorer-row" : ""),
    "data-explorer-folder": item.id,
    "data-selected": String(panel.explorerSelectedFolder === item.id),
    ...(!tree && panel.explorerSelectedFolder === item.id
      ? { "aria-current": "true" }
      : {}),
    ...(tree
      ? {
          "aria-selected": String(panel.explorerSelectedFolder === item.id),
          role: "treeitem",
          "aria-level": item.depth + 1,
          "aria-expanded": String(item.expanded),
        }
      : {}),
  });
  if (tree)
    card.style.paddingInlineStart = Math.min(item.depth, 12) * 14 + "px";
  const open = () => {
    if (!blocked(panel)) navigateExplorer(panel, item.id);
  };
  const body = h(
    "button",
    {
      type: "button",
      class: "folder-card-body",
      "data-explorer-item": item.id,
      "data-library-focus": "folder-" + item.id,
      "aria-label": t("explorerFolderLabel", { name: item.name }),
      title:
        item.path.join(" / ") +
        " · " +
        t("folderCountDetail", { direct: item.direct, total: item.total }),
      onclick: () => {
        if (!blocked(panel)) selectFolder(panel, item.id);
      },
      ondblclick: open,
    },
    [
      explorerIcon(true),
      h("div", { class: "folder-card-info" }, [
        h("h3", { text: item.name }),
        h("span", {
          class: "muted",
          // Total themes including subfolders, the number people look for;
          // the direct count stays in the tooltip.
          text: item.folders
            ? t("control.folderSummary", { folders: item.folders, total: item.total })
            : t("control.folderThemes", { total: item.total }),
        }),
      ]),
    ],
  );
  body.disabled = blocked(panel);
  body.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      open();
    } else if (tree && ["ArrowRight", "ArrowLeft"].includes(event.key)) {
      event.preventDefault();
      if (blocked(panel) || !item.hasContents || item.autoExpanded) return;
      // The library view creates this set before it renders any folder.
      const expanded = /** @type {Set<string>} */ (panel.explorerExpanded);
      if (event.key === "ArrowRight") expanded.add(item.id);
      else expanded.delete(item.id);
      panel.libraryFocus = "folder-" + item.id;
      panel.render();
    }
  });
  if (tree) {
    const expand = h("button", {
      type: "button",
      class: "folder-expand",
      text: item.expanded ? "▾" : "▸",
      "aria-label": t(item.expanded ? "collapseFolder" : "expandFolder", {
        name: item.name,
      }),
      "aria-expanded": String(item.expanded),
      "data-library-focus": "explorer-expand-" + item.id,
      onclick: () => {
        if (blocked(panel)) return;
        const expanded = /** @type {Set<string>} */ (panel.explorerExpanded);
        if (expanded.has(item.id))
          expanded.delete(item.id);
        else expanded.add(item.id);
        panel.libraryFocus = "explorer-expand-" + item.id;
        panel.render();
      },
    });
    expand.disabled = blocked(panel) || !item.hasContents || item.autoExpanded;
    card.append(expand);
  }
  card.append(body);
  const manage = panel.button("", () => {
    openGroupManager(panel, {
      selected: item.id,
      returnFocus: "folder-actions-" + item.id,
    });
  });
  manage.className = "icon-button folder-card-actions";
  manage.setAttribute("aria-label", t("manageGroups") + " · " + item.name);
  manage.setAttribute("data-library-focus", "folder-actions-" + item.id);
  manage.title = /** @type {string} */ (manage.getAttribute("aria-label"));
  manage.append(icon("sliders"));
  card.append(manage);
  attachFolderDrop(panel, card, item.id);
  return card;
}

/** @param {HTMLElement} content */
export function explorerKeyboard(content) {
  content.addEventListener("keydown", (event) => {
    if (
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
      event.altKey
    )
      return;
    const items = [
      .../** @type {NodeListOf<HTMLButtonElement>} */ (
        content.querySelectorAll("[data-explorer-item]")
      ),
    ].filter(
      (button) => !button.disabled,
    );
    if (!items.length) return;
    const at = items.indexOf(/** @type {HTMLButtonElement} */ (event.target));
    if (at < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : Math.max(
              0,
              Math.min(
                items.length - 1,
                at + (event.key === "ArrowDown" ? 1 : -1),
              ),
            );
    items[next].focus();
  });
}

/**
 * @param {Panel} panel
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {string[]}
 */
function dragIds(panel, dataTransfer, read = false) {
  const active = panel.libraryDrag;
  if (
    blocked(panel) ||
    !active ||
    !dataTransfer ||
    dataTransfer.files?.length ||
    !Array.from(dataTransfer.types || []).includes(themeDragMime)
  )
    throw Error(t("explorerInvalidDrop"));
  /** @type {any} Untrusted drag data, validated below. */
  let payload = active;
  if (read) {
    if (typeof dataTransfer.getData !== "function")
      throw Error(t("explorerInvalidDrop"));
    const text = dataTransfer.getData(themeDragMime);
    if (!text || text.length > 1024 * 1024)
      throw Error(t("explorerInvalidDrop"));
    try {
      payload = JSON.parse(text);
    } catch {
      throw Error(t("explorerInvalidDrop"));
    }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw Error(t("explorerInvalidDrop"));
  const ids = payload.ids;
  if (
    payload.version !== 1 ||
    payload.kind !== "themes" ||
    payload.token !== active.token ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 2048 ||
    ids.some(
      (id) =>
        typeof id !== "string" || !Object.hasOwn(panel.c.summary.themes, id),
    ) ||
    new Set(ids).size !== ids.length ||
    JSON.stringify(ids) !== JSON.stringify(active.ids)
  )
    throw Error(t("explorerInvalidDrop"));
  return ids;
}

/**
 * @param {Panel} panel
 * @param {HTMLElement} card
 * @param {string} id
 */
export function attachThemeDrag(panel, card, id) {
  card.setAttribute("draggable", String(!blocked(panel)));
  card.addEventListener("dragstart", (event) => {
    if (
      blocked(panel) ||
      !event.dataTransfer ||
      !Object.hasOwn(panel.c.summary.themes, id)
    ) {
      event.preventDefault();
      return;
    }
    // The library view creates the selection before it renders any card.
    const selection = /** @type {Set<string>} */ (panel.librarySelection);
    const ids = selection.has(id)
      ? [...selection]
      : [id];
    if (
      !ids.length ||
      ids.length > 2048 ||
      ids.some((key) => !Object.hasOwn(panel.c.summary.themes, key))
    ) {
      event.preventDefault();
      panel.message = t("batchSizeLimit");
      panel.render();
      return;
    }
    panel.libraryDrag = {
      version: 1,
      kind: "themes",
      token: crypto.randomUUID(),
      ids,
    };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      themeDragMime,
      JSON.stringify(panel.libraryDrag),
    );
    card.setAttribute("data-dragging", "true");
  });
  card.addEventListener("dragend", () => {
    panel.libraryDrag = null;
    card.setAttribute("data-dragging", "false");
    for (const target of panel.shadow.querySelectorAll("[data-drop-hover]"))
      target.setAttribute("data-drop-hover", "false");
  });
}

/**
 * @param {Panel} panel
 * @param {HTMLElement} card
 * @param {string} groupId
 */
export function attachFolderDrop(panel, card, groupId) {
  card.setAttribute("data-drop-folder", groupId);
  /**
   * @param {DataTransfer | null} transfer
   * @param {boolean} read
   */
  const validate = (transfer, read) => {
    if (!Object.hasOwn(organization(panel).groups, groupId))
      throw Error(t("batchMissingGroup"));
    const ids = dragIds(panel, transfer, read);
    if (ids.every((id) => organization(panel).themes[id]?.groupId === groupId))
      throw Error(t("explorerSameFolder"));
    return ids;
  };
  card.addEventListener("dragover", (event) => {
    try {
      validate(event.dataTransfer, false);
      event.preventDefault();
      /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = "move";
      card.setAttribute("data-drop-hover", "true");
    } catch {
      card.setAttribute("data-drop-hover", "false");
    }
  });
  card.addEventListener("dragleave", (event) => {
    if (!card.contains?.(/** @type {Node | null} */ (event.relatedTarget)))
      card.setAttribute("data-drop-hover", "false");
  });
  card.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    card.setAttribute("data-drop-hover", "false");
    let ids;
    try {
      ids = validate(event.dataTransfer, true);
    } catch (error) {
      panel.libraryDrag = null;
      panel.message = /** @type {Error} */ (error).message;
      panel.render();
      return;
    }
    panel.libraryDrag = null;
    await panel.action(() => writeOrganizationBatch(panel, ids, { groupId }))();
  });
}
