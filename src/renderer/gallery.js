// @ts-check
import { t } from "./messages.js";
import { draftRecovery } from "./draft-recovery.js";
import { themeCards, themeFacets } from "./theme-card.js";
import { h, icon, withIcon, iconButton } from "./components.js";
import { internalClick } from "./trusted-input.js";
import { appearanceText } from "./appearance-messages.js";
import { themeMetadata } from "./theme-metadata.js";
import { backgroundExportText } from "./background-export.js";
import { folderBrowser } from "./library-folders.js";
import {
  explorerContents,
  navigateExplorer,
} from "../core/library-explorer.js";
import {
  explorerToolbar,
  explorerFolder,
  explorerKeyboard,
} from "./library-explorer.js";
import {
  filterLibrary,
  libraryIndex,
  sortLibrary,
} from "../core/library-filter.js";
import {
  libraryPageSizes,
  paginateLibrary,
} from "../core/library-pagination.js";
import {
  libraryPagination,
  searchablePicker,
  restoreLibraryFocus,
} from "./library-controls.js";
import {
  organization,
  groupManager,
  openGroupManager,
  libraryDialog,
  batchSelection,
  batchOrganization,
} from "./library-organization.js";
/** @typedef {import("./panel.js").Panel} Panel */
/**
 * Panel fields the library filters write by name.
 * @typedef {"filter" | "favoriteFilter" | "tagFilter" | "characterFilter" | "skinFilter" | "typeFilter" | "librarySort" | "groupFilter"} FilterKey
 */
/**
 * @param {Panel} panel
 * @param {HTMLElement} section
 */
export function galleryPage(panel, section) {
  if (panel.metadataMode === "create") {
    section.append(themeMetadata(panel, true));
    return;
  }
  const data = organization(panel);
  const themes = panel.c.summary.themes;
  panel.folderIncludeChildren ??= false;
  panel.libraryView ??= "folders";
  panel.libraryDisplay ??= "preview";
  panel.explorerExpanded ??= new Set();
  const catalog = panel.c.libraryIndex ?? libraryIndex(themes, data);
  const { facets, folders } = catalog;
  const hasFolders = folders.children.get(null)?.length;
  const empty = !catalog.labels.size && !hasFolders;
  const { optionsMenu, optionsSummary, optionsContent, request, createActions } = galleryHeader(panel, section, empty);
  panel.librarySelection ??= new Set();
  for (const id of panel.librarySelection)
    if (!Object.hasOwn(themes, id)) panel.librarySelection.delete(id);
  panel.libraryPickers ??= {};
  const filterState = /** @type {Record<FilterKey, string | boolean | null | undefined>} */ (panel);
  for (const [key, values] of Object.entries(facets)) {
    const property = /** @type {FilterKey} */ (key === "tags" ? "tagFilter" : key + "Filter");
    if (filterState[property] && !values.includes(/** @type {string} */ (filterState[property])))
      filterState[property] = "";
  }
  if (
    panel.groupFilter &&
    panel.groupFilter !== "all" &&
    panel.groupFilter !== "ungrouped" &&
    !data.groups[panel.groupFilter]
  )
    panel.groupFilter = "";
  const matching = sortLibrary(
    filterLibrary(themes, data, {
      query: panel.filter,
      favorites: panel.favoriteFilter,
      tag: panel.tagFilter,
      character: panel.characterFilter,
      skin: panel.skinFilter,
      type: panel.typeFilter,
    }, catalog),
    data,
    panel.librarySort,
    folders,
  );
  const faceted = !!(
    panel.favoriteFilter ||
    panel.tagFilter ||
    panel.characterFilter ||
    panel.skinFilter ||
    panel.typeFilter
  );
  const model = explorerContents(themes, data, {
    entries: matching,
    location: panel.groupFilter,
    view: panel.libraryView,
    includeChildren: panel.folderIncludeChildren,
    expanded: panel.explorerExpanded,
    query: panel.filter,
    faceted,
    filtered: faceted || !!panel.filter,
  }, folders);
  const entries = model.themes;
  const pageSize = libraryPageSizes.includes(/** @type {number} */ (panel.libraryPageSize))
    ? /** @type {number} */ (panel.libraryPageSize)
    : 24;
  const page = paginateLibrary(model.items, panel.page, pageSize);
  panel.page = page.page;
  /**
   * @param {FilterKey} key
   * @param {string | boolean} value
   * @param {string} [focus]
   */
  const filter = (key, value, focus = key) => {
    filterState[key] = value;
    panel.page = 0;
    panel.libraryScrollTop = 0;
    panel.libraryFocus = focus;
    panel.render();
  };
  const search = h("input", {
    type: "search",
    class: "search",
    placeholder: t("searchHint"),
    "aria-label": t("librarySearch"),
    "data-library-focus": "filter",
    value: panel.filter || "",
  });
  // A timer from the previous syllable must not replace a live IME input.
  let composing = false;
  const cancelSearch = () => clearTimeout(panel.searchTimer);
  const commitSearch = () => {
    cancelSearch();
    if (!composing && search.isConnected && panel.filter !== search.value) filter("filter", search.value);
  };
  const searchSoon = () => {
    cancelSearch();
    if (!composing) panel.searchTimer = setTimeout(commitSearch, 90);
  };
  panel.pageResources.push(cancelSearch);
  search.onchange = commitSearch;
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || composing) return;
    event.preventDefault();
    commitSearch();
  });
  search.addEventListener("compositionstart", () => {
    composing = true;
    cancelSearch();
  });
  search.addEventListener("input", (event) => {
    if (/** @type {InputEvent} */ (event).isComposing) cancelSearch();
    else searchSoon();
  });
  search.addEventListener("compositionend", () => {
    composing = false;
    searchSoon();
  });
  const sort = h("select", {
    "aria-label": t("sortThemes"),
    "data-library-focus": "librarySort",
  });
  for (const [value, key] of [
    ["library", "sortLibrary"],
    ["name-asc", "sortNameAsc"],
    ["name-desc", "sortNameDesc"],
    ["favorites", "sortFavorites"],
    ["group", "sortGroup"],
  ])
    sort.append(h("option", { value, text: t(key) }));
  sort.value = panel.librarySort || "library";
  sort.onchange = () => filter("librarySort", sort.value);
  const size = h("select", {
    "aria-label": t("pageSize"),
    "data-library-focus": "libraryPageSize",
  });
  for (const value of libraryPageSizes)
    size.append(
      h("option", { value, text: t("pageSizeOption", { count: value }) }),
    );
  size.value = String(pageSize);
  size.onchange = () => {
    panel.libraryPageSize = Number(size.value);
    panel.page = Math.floor(page.start / panel.libraryPageSize);
    panel.libraryFocus = "libraryPageSize";
    panel.libraryScrollTop = 0;
    panel.render();
  };
  const tools = h("div", { class: "library-toolbar" }, [
    h("div", { class: "library-search" }, [icon("search"), search]),
  ]);
  /**
   * @param {FilterKey} key
   * @param {string} label
   * @param {[string, string][]} options
   * @param {string} emptyLabel
   */
  const picker = (key, label, options, emptyLabel) => {
    const pickers = /** @type {NonNullable<Panel["libraryPickers"]>} */ (panel.libraryPickers);
    pickers[key] ??= {};
    return searchablePicker(panel, {
      key,
      label,
      options,
      emptyLabel,
      value: /** @type {string} */ (filterState[key] || ""),
      state: pickers[key],
      onChange: (/** @type {string} */ value, /** @type {string} */ focus) =>
        key === "groupFilter"
          ? navigateExplorer(panel, value, focus)
          : filter(key, value, focus),
    });
  };
  const tag = picker(
    "tagFilter",
    t("tags"),
    facets.tags.map((name) => [name, name]),
    t("allTags"),
  );
  const favorites = panel.button(t("favorites"), () =>
    filter("favoriteFilter", !panel.favoriteFilter),
  );
  favorites.setAttribute("aria-pressed", String(!!panel.favoriteFilter));
  favorites.prepend(icon("star"));
  const selectionToggle = panel.button(t("selectThemes"), () => {
    panel.librarySelectionMode = !panel.librarySelectionMode;
    if (!panel.librarySelectionMode) panel.batchOrganizationOpen = false;
    panel.libraryOptionsOpen = false;
    panel.libraryFocus = "library-options";
  });
  selectionToggle.setAttribute(
    "aria-pressed",
    String(!!panel.librarySelectionMode),
  );
  const clearFilters = () => {
    panel.favoriteFilter = false;
    panel.tagFilter = panel.filter = "";
    panel.characterFilter = panel.skinFilter = panel.typeFilter = "";
    panel.page = 0;
    panel.libraryScrollTop = 0;
  };
  const filters = h("details", { class: "library-filter-menu" });
  filters.open = !!panel.libraryFiltersOpen;
  const filterSummary = h(
    "summary",
    {
      "data-library-focus": "library-filters",
      "aria-label": t("libraryFilters"),
    },
    [icon("sliders"), h("span", { text: t("libraryFilters") })],
  );
  const activeFilters = /** @type {FilterKey[]} */ ([
    "tagFilter",
    "characterFilter",
    "skinFilter",
    "typeFilter",
  ]).filter((key) => !!filterState[key]);
  const filterCount = activeFilters.length + Number(!!panel.favoriteFilter);
  if (filterCount)
    filterSummary.append(
      h("span", {
        class: "filter-count",
        text: String(filterCount),
      }),
    );
  filters.addEventListener("toggle", () => {
    panel.libraryFiltersOpen = filters.open;
  });
  filters.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // A nested picker gets the first Escape; the next one closes the filter panel.
    if (event.defaultPrevented) return;
    filters.open = panel.libraryFiltersOpen = false;
    filterSummary.focus();
    event.preventDefault();
  });
  filters.append(
    filterSummary,
    h("div", { class: "library-filter-panel" }, [
      h("div", { class: "filter-panel-heading" }, [
        h("strong", { text: t("libraryFilters") }),
        panel.button(t("clearFilters"), clearFilters),
      ]),
      h("div", { class: "library-filters" }, [
        favorites,
        tag,
        ...themeFacets
          .filter(([facet]) => facets[facet].length)
          .map(([facet, label]) =>
            picker(
              /** @type {FilterKey} */ (facet + "Filter"),
              t(label),
              facets[facet].map((name) => [name, name]),
              t("allValues"),
            ),
          ),
      ]),
    ]),
  );
  tools.append(filters);
  optionsContent.append(
    ...(panel.c.backgroundView
      ? [
          panel.button(appearanceText("backgroundOnly"), () =>
            /** @type {NonNullable<typeof panel.c.backgroundView>} */ (panel.c.backgroundView).toggle(),
          ),
        ]
      : []),
    h("div", { class: "library-view-options" }, [
      h("label", { text: t("sortThemes") }),
      sort,
      h("label", { text: t("pageSize") }),
      size,
    ]),
    selectionToggle,
    panel.button(t("manageGroups"), () => {
      openGroupManager(panel, { selected: panel.groupFilter });
    }),
    request,
    h("div", { class: "library-scope" }, [
      h("span", { class: "muted", text: t("scope") }),
      panel.scope(),
    ]),
  );
  const pageThemes = page.entries
    .filter((item) => item.kind === "theme")
    .map(({ id, entry }) => /** @type {[string, typeof entry]} */ ([id, entry]));
  const sidebar = !empty && (panel.explorerSidebarOpen ??
    (!!hasFolders && !globalThis.matchMedia?.("(max-width: 600px)").matches));
  const shell = h("div", {
    class: "library-explorer-shell",
    "data-sidebar": String(sidebar),
    "data-empty": String(empty),
  });
  if (sidebar)
    shell.append(
      h(
        "aside",
        { class: "explorer-sidebar", "aria-label": t("folderNavigation") },
        [
          folderBrowser(panel, folders, (/** @type {string} */ value, /** @type {string} */ focus) =>
            navigateExplorer(panel, value, focus),
          ),
        ],
      ),
    );
  const simple = !hasFolders && !model.location && !panel.explorerBack?.length && !panel.explorerForward?.length;
  const content = h("div", { class: "explorer-content", "data-simple": String(simple) });
  shell.append(content);
  content.append(explorerToolbar(panel, model, sidebar));
  if (!empty) content.append(tools);
  if (panel.librarySelectionMode)
    content.append(batchSelection(panel, pageThemes, entries));
  if (activeFilters.length || panel.filter || panel.favoriteFilter) {
    const chips = h("div", { class: "library-active-filters" });
    for (const key of [
      ...activeFilters,
      ...(panel.filter ? ["filter"] : []),
      ...(panel.favoriteFilter ? ["favoriteFilter"] : []),
    ]) {
      const value = key === "favoriteFilter" ? t("favorites") : /** @type {string} */ (filterState[/** @type {FilterKey} */ (key)]);
      const chip = h(
        "button",
        {
          type: "button",
          class: "filter-chip",
          "aria-label": t("removeLibraryFilter", { value }),
          onclick: () => {
            if (
              panel.busy ||
              panel.c.externalApplying ||
              panel.externalApplying
            )
              return;
            filter(
              /** @type {FilterKey} */ (key),
              key === "favoriteFilter" ? false : "",
              "library-filters",
            );
          },
        },
        [h("span", { text: value }), icon("close")],
      );
      chips.append(chip);
    }
    content.append(chips);
  }
  const menus = [filters, optionsMenu];
  /** @param {Event} event */
  const dismiss = (event) => {
    const path = event.composedPath?.() || [];
    for (const menu of menus)
      if (menu.open && !path.includes(menu)) menu.open = false;
  };
  if (document.addEventListener) {
    document.addEventListener("pointerdown", dismiss);
    panel.pageResources.push(() =>
      document.removeEventListener("pointerdown", dismiss),
    );
  }
  optionsMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    optionsMenu.open = panel.libraryOptionsOpen = false;
    optionsSummary.focus();
    event.preventDefault();
  });
  /** @param {"top" | "bottom"} position */
  const pager = (position) =>
    libraryPagination(panel, {
      total: page.total,
      page: page.page,
      pageSize,
      key: "library-" + position,
      onPage: (/** @type {number} */ value, /** @type {string} */ focus) => {
        panel.page = value;
        panel.libraryScrollTop = 0;
        panel.libraryFocus = focus.replace("library-bottom", "library-top");
        panel.render();
      },
    });
  if (!empty) content.append(
    h("p", {
      class: "explorer-result muted",
      text: !model.folders ? t("control.folderThemes", { total: entries.length }) : t("explorerResultCount", {
        folders: model.folders,
        themes: entries.length,
      }),
    }),
    ...(page.total > pageSize ? [pager("top")] : []),
  );
  const grid = h("div", {
    class:
      "grid explorer-items" +
      (panel.libraryDisplay === "list" ? " explorer-list" : "") +
      (panel.libraryView === "tree" ? " explorer-tree" : ""),
    "aria-label": t("explorerContents"),
    ...(panel.libraryView === "tree" ? { role: "tree" } : {}),
  });
  explorerKeyboard(grid);
  const addTheme = themeCards(panel, model, pageSize, data, catalog, panel.librarySelection);
  for (const item of page.entries) {
    if (item.kind === "folder") grid.append(explorerFolder(panel, item));
    else addTheme(grid, item);
  }
  content.append(grid);
  if (!page.total) {
    const search = !!(panel.filter || faceted);
    const heading = empty ? "empty" : search ? "noResults" : "explorerEmptyFolder";
    const help = empty ? "emptyDescription" : search ? "noResultsHint" : "explorerEmptyFolderHint";
    const state = h("div", { class: "empty-state" }, [
      h("div", { class: "empty-icon", "aria-hidden": "true" }, [icon(empty ? "collection" : search ? "search" : "folder")]),
      h("h2", { text: t(heading) }),
      h("p", { text: t(help) }),
    ]);
    if (empty) state.append(h("div", { class: "row" }, createActions));
    content.append(state);
  }
  if (page.total > pageSize) content.append(pager("bottom"));
  section.append(shell);
  if (panel.manageGroups)
    section.append(
      libraryDialog(panel, {
        key: "folders",
        title: t(panel.groupManagerCreate ? "newGroup" : "manageGroups"),
        content: groupManager(panel),
        initialFocus: panel.groupManagerCreate
          ? "new-folder-name"
          : "group-manager-search",
        close: () => {
          panel.manageGroups = false;
          panel.groupDelete = null;
        },
      }),
    );
  else if (panel.librarySelectionMode && panel.batchOrganizationOpen)
    section.append(
      libraryDialog(panel, {
        key: "organization",
        title: t("batchOrganization"),
        content: batchOrganization(panel, pageThemes, entries),
        initialFocus: "batch-group-summary",
        close: () => {
          panel.batchOrganizationOpen = false;
        },
      }),
    );
  const focus = panel.libraryFocus;
  panel.libraryFocus = null;
  if (focus && !panel.manageGroups && !panel.batchOrganizationOpen)
    queueMicrotask(() => restoreLibraryFocus(section, focus));
}

/** @param {Panel} panel @param {HTMLElement} section @param {boolean} empty */
function galleryHeader(panel, section, empty) {
  const importer = h("input", {
    type: "file",
    accept: ".coskin",
    id: "coskin-import",
    class: "visually-hidden",
    "aria-label": ".coskin " + t("import"),
  });
  importer.onchange = panel.action(
    () => importer.files?.[0] && panel.importFile(importer.files[0]),
  );
  const create = panel.button(t("create"), () => panel.create());
  create.className = "primary";
  const createActions = [
    withIcon(create, "plus"),
    withIcon(panel.button(t("import"), () => internalClick(importer)), "upload"),
  ];
  const request = panel.button(t("requestTheme"), () => {
    panel.requestPromptOpen = !panel.requestPromptOpen;
  });
  request.setAttribute("aria-expanded", String(!!panel.requestPromptOpen));
  const close = iconButton(panel, "close", t("close"), () => panel.closePage());
  const settings = panel.c.summary.runtimeSettingsAvailable
    ? iconButton(panel, "settings", t("control.runtimeTitle"), () => panel.c.openSettings())
    : null;
  const optionsMenu = h("details", { class: "library-options-menu" });
  optionsMenu.open = !!panel.libraryOptionsOpen;
  const optionsSummary = h(
    "summary",
    {
      "aria-label": t("libraryOptions"),
      "data-library-focus": "library-options",
    },
    [icon("more")],
  );
  const optionsContent = h("div", { class: "library-options-panel" });
  optionsMenu.append(optionsSummary, optionsContent);
  optionsMenu.addEventListener("toggle", () => {
    panel.libraryOptionsOpen = optionsMenu.open;
  });
  section.append(
    h("header", { class: "page-header library-header" }, [
      h("div", {}, [
        h("span", { class: "brand", text: "CoSkin" }),
        h("h1", { text: t("library") }),
      ]),
      h("div", { class: "row library-actions" }, [
        ...(empty ? [] : createActions),
        importer,
        ...(panel.c.summary.backgroundExportAvailable
          ? [
              withIcon(panel.button(backgroundExportText("downloads"), () => {
                panel.downloadsOpen = true;
              }), "download"),
            ]
          : []),
        optionsMenu,
        ...(settings ? [settings] : []),
        close,
      ]),
    ]),
  );
  const recovery = draftRecovery(panel);
  if (recovery) section.append(recovery);
  if (panel.requestPromptOpen) {
    const prompt = h("textarea", {
      "aria-label": t("requestPromptLabel"),
      spellcheck: "false",
    });
    prompt.value = panel.requestPromptDraft ?? t("requestPromptTemplate");
    prompt.addEventListener("input", () => {
      panel.requestPromptDraft = prompt.value;
    });
    const status = h("span", { role: "status", class: "muted" });
    const copy = h("button", { type: "button", text: t("copyPrompt") });
    copy.addEventListener("click", async () => {
      try {
        if (!navigator.clipboard?.writeText)
          throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(prompt.value);
        status.textContent = t("copiedPrompt");
      } catch {
        prompt.focus();
        prompt.select();
        let copied = false;
        try {
          copied = document.execCommand?.("copy") === true;
        } catch {
          // Leave the text selected so the user can copy it manually.
        }
        status.textContent = copied ? t("copiedPrompt") : t("copyPromptFailed");
      }
    });
    const reset = h("button", { type: "button", text: t("resetPrompt") });
    reset.addEventListener("click", () => {
      prompt.value = t("requestPromptTemplate");
      panel.requestPromptDraft = prompt.value;
      status.textContent = "";
    });
    section.append(
      h("div", { class: "request-prompt" }, [
        h("h2", { text: t("requestTheme") }),
        h("p", { text: t("requestPromptHint") }),
        prompt,
        h("div", { class: "row" }, [copy, reset, status]),
      ]),
    );
  }
  return { optionsMenu, optionsSummary, optionsContent, request, createActions };
}
