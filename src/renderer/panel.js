// @ts-check
import { settingsPage } from "./runtime-settings.js";
import { createModeLayout } from "./mode-layout.js";
import { defaultTargetSelection } from "../core/target-scope.ts";
import { uploadFile, downloadBytes } from "./file-transfer.js";
import { createModeToolbar } from "./mode-toolbar.js";
import { adoptUiStyles } from "./ui-styles.js";
import { UiSession } from "../core/ui-session.ts";
import { t } from "./messages.js";
import { editorContext } from "./editor-context.js";
import { initialEditorTarget } from "./editor-model.js";
import { galleryPage } from "./gallery.js";
import { detailPage } from "./detail.js";
import { backgroundDownloadsPage } from "./background-downloads.js";
import { disposePreviews } from "./previews.js";
import { text } from "./strings.js";
import { validateTheme } from "../core/engine.ts";
import { h } from "./components.js";
import { nativeNavigationTarget } from "./adapter.js";
import { libraryDialog } from "./library-organization.js";
import { EditorDraftSession } from "./editor-draft-session.js";
import { guardTrustedInput } from "./trusted-input.js";
/** @typedef {import("../core/contracts.ts").ThemeDocument} ThemeDocument */
/** @typedef {import("../core/contracts.ts").StateName} StateName */
/** @typedef {import("../core/contracts.ts").ThemeState} ThemeState */
/** @typedef {import("../core/contracts.ts").LayerName} LayerName */
/** @typedef {import("./editor-draft-session.js").DraftRecord} DraftRecord */
/**
 * UI state of one searchable picker, kept across page renders.
 * @typedef {{ open?: boolean, query?: string, page?: number }} PickerState
 */
/**
 * Unsaved values of one detail-page form.
 * @typedef {{ id: string | null, values: any, save: (values: any) => unknown }} DetailDraft
 */
/**
 * Options of `Panel.change`: which rule the edit belongs to.
 * @typedef {object} ChangeOptions
 * @property {string} [target]
 * @property {string | null} [item]
 * @property {string} [profile]
 * @property {StateName} [state]
 * @property {boolean} [clearAllExceptions]
 * @property {boolean} [preview]
 */
export class Panel {
  /** @param {import("./controller.js").Controller} controller */
  constructor(controller) {
    this.c = controller;
    this.session = new UiSession();
    /** @type {string | null} */
    this.selected = null;
    /** @type {ThemeDocument[]} */
    this.history = [];
    /** @type {ThemeDocument[]} */
    this.redo = [];
    /** @type {(() => void)[]} */
    this.pageResources = [];
    // Fields set lazily here or by the page modules. Declared without values:
    // each statement only names the field for the checker.
    /**
     * The edited document. Pages that read it only render while it is loaded;
     * it is cleared after the selected theme is deleted.
     * @type {ThemeDocument}
     */
    this.doc;
    /** @type {number} */
    this.baseRevision;
    /** @type {string} */
    this.profile;
    /** @type {string | undefined} */
    this.target;
    /** @type {string | null | undefined} */
    this.targetItem;
    /** @type {string | null | undefined} */
    this.pickedItem;
    /** @type {StateName | undefined} */
    this.state;
    /** @type {LayerName | null | undefined} */
    this.selectedLayer;
    /** @type {string | undefined} */
    this.activeSection;
    /** @type {boolean | undefined} */
    this.dirty;
    /** @type {boolean | undefined} */
    this.busy;
    /** @type {boolean | undefined} Page modules also treat this as busy (mirrors `c.externalApplying`). */
    this.externalApplying;
    /** @type {EditorDraftSession | undefined} */
    this.drafts;
    /** @type {DraftRecord[] | undefined} */
    this.recoverableDrafts;
    /** @type {HTMLElement | undefined} */
    this.toast;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.noticeTimer;
    /** @type {HTMLElement | null | undefined} */
    this.pendingNavigation;
    /** @type {(() => void) | null | undefined} */
    this.pageCleanup;
    /** @type {string | null | undefined} Theme id awaiting delete confirmation. */
    this.deleteConfirm;
    /** @type {string | null | undefined} */
    this.metadataMode;
    /** @type {boolean | undefined} */
    this.settingsOpen;
    /** @type {boolean | undefined} */
    this.downloadsOpen;
    /** @type {number | undefined} */
    this.libraryScrollTop;
    /** @type {boolean | undefined} */
    this.backgroundExportOpen;
    /** @type {Map<string, import("./background-export.js").BackgroundExportFormState> | undefined} */
    this.backgroundExports;
    /** @type {number | undefined} */
    this.downloadsOffset;
    /** @type {Record<string, any> | undefined} Host runtime settings. */
    this.runtimeSettings;
    /** @type {Record<string, any> | null | undefined} */
    this.runtimeSettingsDraft;
    /** @type {{ status: string, version?: string } | undefined} Host update reply. */
    this.updateStatus;
    /** @type {boolean | undefined} */
    this.updateRequesting;
    // Detail page.
    /** @type {boolean | undefined} */
    this.detailMoreOpen;
    /** @type {{ ids: string[], pages: Map<string, number> } | undefined} */
    this.detailNavigation;
    /** @type {{ from: string | null, id: string } | null | undefined} */
    this.detailNavigationPending;
    /** @type {Map<string, DetailDraft> | undefined} */
    this.detailDrafts;
    // Editor.
    /** @type {string | undefined} */
    this.effectEvent;
    /** @type {string | undefined} */
    this.effectCategory;
    /** @type {string | null | undefined} */
    this.effectDelete;
    /** @type {any} Host `effect-import` reply that reported a conflict. */
    this.effectConflict;
    // Library page.
    /** @type {string | undefined} */
    this.filter;
    /** @type {boolean | undefined} */
    this.favoriteFilter;
    /** @type {string | undefined} */
    this.tagFilter;
    /** @type {string | undefined} */
    this.characterFilter;
    /** @type {string | undefined} */
    this.skinFilter;
    /** @type {string | undefined} */
    this.typeFilter;
    /** @type {string | null | undefined} Folder location: a group id, "all", "ungrouped" or "". */
    this.groupFilter;
    /** @type {import("../core/library-explorer.js").ExplorerFrame[] | undefined} */
    this.explorerBack;
    /** @type {import("../core/library-explorer.js").ExplorerFrame[] | undefined} */
    this.explorerForward;
    /** @type {Map<string, import("../core/library-explorer.js").ExplorerFrame> | undefined} */
    this.explorerLocations;
    /** @type {string | undefined} */
    this.librarySort;
    /** @type {number | undefined} */
    this.page;
    /** @type {number | undefined} */
    this.libraryPageSize;
    /** @type {string | null | undefined} */
    this.libraryFocus;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.searchTimer;
    /** @type {string | undefined} */
    this.libraryView;
    /** @type {string | undefined} */
    this.libraryDisplay;
    /** @type {boolean | undefined} */
    this.folderIncludeChildren;
    /** @type {Set<string> | undefined} */
    this.explorerExpanded;
    /** @type {boolean | undefined} */
    this.explorerSidebarOpen;
    /** @type {string | null | undefined} */
    this.explorerSelectedFolder;
    /** @type {Set<string> | undefined} */
    this.librarySelection;
    /** @type {boolean | undefined} */
    this.librarySelectionMode;
    /** @type {Record<string, PickerState> | undefined} */
    this.libraryPickers;
    /** @type {boolean | undefined} */
    this.libraryOptionsOpen;
    /** @type {boolean | undefined} */
    this.libraryFiltersOpen;
    /** @type {boolean | undefined} */
    this.libraryViewOptionsOpen;
    /** @type {string | null | undefined} */
    this.libraryDialogReturnFocus;
    /** @type {{ version: number, kind: string, token: string, ids: string[] } | null | undefined} */
    this.libraryDrag;
    /** @type {boolean | undefined} */
    this.requestPromptOpen;
    /** @type {string | undefined} */
    this.requestPromptDraft;
    // Folder tree and folder manager.
    /** @type {Set<string> | undefined} */
    this.folderExpanded;
    /** @type {string | null | undefined} */
    this.folderTreeFocused;
    /** @type {string | undefined} */
    this.folderTreeLocation;
    /** @type {string | undefined} */
    this.folderTreeQuery;
    /** @type {number | undefined} */
    this.folderTreeScrollTop;
    /** @type {boolean | undefined} */
    this.manageGroups;
    /** @type {boolean | undefined} */
    this.groupManagerCreate;
    /** @type {string | null | undefined} */
    this.groupManagerSelected;
    /** @type {number | undefined} */
    this.groupManagerPage;
    /** @type {string | undefined} */
    this.groupManagerQuery;
    /** @type {string | null | undefined} */
    this.groupDelete;
    /** @type {string | undefined} */
    this.groupCreateParent;
    /** @type {string | undefined} */
    this.groupCreateDraft;
    /** @type {PickerState | undefined} */
    this.groupCreatePicker;
    /** @type {Record<string, string> | undefined} */
    this.groupNameDrafts;
    /** @type {Record<string, string> | undefined} */
    this.groupParentDrafts;
    /** @type {Record<string, PickerState> | undefined} */
    this.groupParentPickers;
    // Batch organization.
    /** @type {boolean | undefined} */
    this.batchOrganizationOpen;
    /** @type {{ count: number, total: number } | null | undefined} */
    this.batchProgress;
    /** @type {string | undefined} */
    this.batchGroup;
    /** @type {PickerState | undefined} */
    this.batchGroupPicker;
    /** @type {string | undefined} */
    this.batchTagsDraft;
    this.modeLayout = createModeLayout();
    /** @type {WeakMap<ThemeDocument, Partial<Pick<Panel, "target" | "targetItem" | "pickedItem" | "state">>>} Target selection to restore with each undo entry. */
    this.scopeUndo = new WeakMap();
    this.draftGeneration = 0;
    this.draftWrite = Promise.resolve();
    this.entry = h("button", {
      "aria-label": text.entry,
      title: text.entry,
      text: "✦",
      type: "button",
      onclick: () => this.toggle(),
    });
    this.entry.dataset.coskinUi = "";
    Object.assign(this.entry.style, {
      width: "36px",
      height: "36px",
      background: "transparent",
      color: "inherit",
      border: "0",
      borderRadius: "8px",
      cursor: "pointer",
      webkitAppRegion: "no-drag",
    });
    this.host = h("div", { "data-coskin-ui": "", hidden: "" });
    this.contextAbort = new AbortController();
    // Every host change the panel makes starts from input inside this root
    // (delete, import, export, settings, unbind). It is closed and drops
    // untrusted input, so page scripts sharing the DOM cannot drive it.
    this.shadow = this.host.attachShadow({ mode: "closed" });
    guardTrustedInput(this.shadow, this.contextAbort.signal);
    guardTrustedInput(this.entry, this.contextAbort.signal);
    adoptUiStyles(this.shadow);
    this.editToolbar = createModeToolbar(this, "editing");
    this.editBar = this.editToolbar.host;
    this.previewToolbar = createModeToolbar(this, "preview");
    this.previewBar = this.previewToolbar.host;
    document.addEventListener(
      "click",
      (event) => {
        const target = nativeNavigationTarget(event.target);
        if (!target || target === this.entry) return;
        if (this.editing && this.dirty) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.pendingNavigation = /** @type {HTMLElement} */ (target);
          this.closePrompt = true;
          this.host.hidden = false;
          this.render();
          return;
        }
        this.c.stopReplay(false);
        this.closePage();
        this.session.hide();
        this.modeLayout.update(false);
        this.editBar.hidden = true;
        this.previewBar.hidden = true;
        this.c.preview = null;
        this.c.render();
      },
      { capture: true, signal: this.contextAbort.signal },
    );
    document.addEventListener(
      "contextmenu",
      (event) => this.contextMenu(event),
      { capture: true, signal: this.contextAbort.signal },
    );
    document.body.append(this.host);
  }
  ensureEntry() {
    if (!this.entry.isConnected) this.c.adapter.entry(this.entry);
  }
  get editing() {
    return this.session.editing;
  }
  get detail() {
    return this.session.page === "detail";
  }
  set detail(value) {
    this.session.show(value ? "detail" : "library");
  }
  toggle() {
    if (!this.host.hidden && this.dirty) {
      this.closePrompt = true;
      this.render();
      return;
    }
    if (!this.host.hidden && this.host.dataset.mode === "gallery") {
      this.closePage();
      return;
    }
    this.openPage();
    this.render();
  }
  openPage() {
    if (this.editing) {
      this.message = t("panel.finishFirst");
      this.host.hidden = false;
      this.render();
      return;
    }
    this.modeLayout.update(false);
    this.pageCleanup?.();
    this.session.show();
    this.entry.setAttribute("aria-current", "page");
    this.entry.style.background = "var(--color-token-surface-hover, #ffffff10)";
    this.host.dataset.mode = "gallery";
    this.pageCleanup = this.c.adapter.openPage(this.host);
    this.host.hidden = false;
    this.render();
    // The page layout cannot reach into the closed root to focus the page.
    queueMicrotask(() => /** @type {HTMLElement | null} */ (this.shadow.querySelector("button"))?.focus());
    this.refreshDrafts();
  }
  closePage() {
    for (const dispose of this.pageResources) dispose();
    this.pageResources = [];
    this.entry.removeAttribute("aria-current");
    this.entry.style.background = "transparent";
    if (this.session.view.kind === "page") this.session.hide();
    this.pageCleanup?.();
    this.pageCleanup = null;
    this.host.hidden = true;
  }
  enterEdit() {
    this.message = "";
    this.closePage();
    this.session.edit();
    this.modeLayout.update(true);
    this.editBar.hidden = false;
    this.activeSection = "image";
    this.selectTarget(initialEditorTarget(this.doc, this.profile));
    this.host.dataset.mode = "editor";
    Object.assign(this.host.style, { left: "auto", right: "16px", top: "112px" });
    this.host.hidden = false;
    this.preview();
    this.render();
  }
  /** @param {string} target */
  selectTarget(target) {
    this.target = target;
    Object.assign(this, defaultTargetSelection(target, null));
    this.targetTitle = "";
    this.selectedLayer = null;
    this.state = "base";
  }
  startPreview() {
    const started = performance.now();
    this.closePage();
    this.session.preview();
    this.modeLayout.update(true);
    this.c.preview = { document: this.doc, profile: this.profile };
    this.c.render();
    this.previewBar.hidden = false;
    this.c.lastPreviewAction = { action: "start", totalMs: Math.round(performance.now() - started) };
  }
  endPreview() {
    const started = performance.now();
    this.c.stopReplay(false);
    this.session.finish();
    this.modeLayout.update(false);
    this.c.preview = null;
    this.c.render();
    this.previewBar.hidden = true;
    this.openPage();
    this.c.lastPreviewAction = { action: "cancel", totalMs: Math.round(performance.now() - started) };
  }
  async exitEdit() {
    if (this.dirty) {
      this.closePrompt = true;
      this.host.hidden = false;
      this.render();
      return;
    }
    this.c.stopReplay(false);
    this.session.finish();
    this.modeLayout.update(false);
    this.editBar.hidden = true;
    this.host.hidden = true;
    this.c.preview = null;
    this.c.render();
    if (this.pendingNavigation) {
      const target = this.pendingNavigation;
      this.pendingNavigation = null;
      this.session.hide();
      target.click();
    } else this.openPage();
  }
  /** @param {MouseEvent} event */
  contextMenu(event) {
    if (
      !this.editing ||
      event.composedPath().includes(this.host) ||
      event.composedPath().includes(this.editBar)
    )
      return;
    const node = event.target;
    if (!(node instanceof Node)) return;
    const candidates = /** @type {NonNullable<import("./controller.js").Controller["targets"]>} */ (this.c.targets).filter((target) =>
      target.el.contains(node),
    );
    const target =
      candidates.find(
        (candidate) =>
          !candidates.some(
            (other) => other !== candidate && candidate.el.contains(other.el),
          ),
      ) || null;
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (this.target !== target.target) this.selectedLayer = null;
    this.target = target.target;
    this.state = "base";
    Object.assign(this, defaultTargetSelection(target.target, target.item));
    this.targetTitle = target.item
      ? (
          target.el.getAttribute("aria-label") || (target.el.textContent ?? "").trim()
        ).slice(0, 80)
      : "";
    this.message = "";
    this.activeSection = "image";
    this.host.dataset.mode = "editor";
    this.host.style.left = "auto";
    this.host.style.right = "16px";
    this.host.style.top = "112px";
    this.host.hidden = false;
    this.render();
  }
  /**
   * Status messages live in one toast outside the page. Showing or expiring a
   * message must not rebuild the page: that dropped half-typed input and the
   * caret, and a message rendered at the top was out of view on long pages.
   */
  /** @returns {string} */
  get message() {
    return this.currentMessage || "";
  }
  /**
   * Any new message, however it is set, is shown once by the next render.
   * @param {string | null | undefined} value
   */
  set message(value) {
    /** @type {string} */
    this.currentMessage = value || "";
    this.messagePending = !!value;
  }
  /** @param {string | null | undefined} message */
  notify(message) {
    this.currentMessage = message || "";
    this.messagePending = false;
    this.toast ??= Object.assign(h("output", { class: "panel-toast", role: "status" }), { hidden: true });
    if (!this.toast.isConnected) this.shadow.append(this.toast);
    clearTimeout(this.noticeTimer);
    this.toast.textContent = message ?? null;
    this.toast.hidden = !message;
    if (message)
      this.noticeTimer = setTimeout(() => {
        /** @type {HTMLElement} */ (this.toast).hidden = true;
        this.currentMessage = "";
      }, 5000);
  }
  /**
   * @param {() => unknown} fn
   * @returns {() => Promise<void>}
   */
  action(fn) {
    return async () => {
      if (this.busy || this.c.externalApplying) return;
      this.busy = true;
      try {
        await fn();
      } catch (e) {
        this.message = /** @type {Error} */ (e).message;
      }
      this.busy = false;
      this.render();
      if (this.c.decorationRefreshPending) this.c.schedule();
    };
  }
  /**
   * @param {string} label
   * @param {() => unknown} fn
   * @param {boolean} [disabled]
   */
  button(label, fn, disabled = false) {
    const e = /** @type {HTMLButtonElement} */ (h("button", {
      type: "button",
      text: label,
      onclick: this.action(fn),
    }));
    e.disabled = disabled || !!this.busy;
    return e;
  }
  scope() {
    const row = h("div", { class: "scope-control" });
    const select = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("scope") }));
    for (const [value, label] of [
      ["global", t("global")],
      ["project", t("project")],
      ["thread", t("thread")],
    ]) {
      const opt = /** @type {HTMLOptionElement} */ (h("option", { value, text: label }));
      opt.disabled = value !== "global" && !this.c.adapter.context()[/** @type {"thread" | "project"} */ (value)];
      select.append(opt);
    }
    select.value = this.scopeKind || "global";
    select.onchange = () => {
      this.scopeKind = select.value;
      this.render();
    };
    row.append(
      h("label", {
        class: this.editing ? "" : "visually-hidden",
        text: t("scope"),
      }),
      select,
    );
    return row;
  }
  scopeData() {
    const scope = this.scopeKind || "global";
    return { scope, contextId: this.c.adapter.context()[/** @type {"thread" | "project"} */ (scope)] };
  }
  async stopDraft() {
    // Autosave is a recovery aid. A host that cannot store a draft must not
    // block save, discard or navigation; the failure is reported instead.
    // Exit is the exception: false keeps CoSkin running until the user saves
    // or explicitly discards (Controller.persistDraftForExit).
    try {
      await this.drafts?.flush();
      return true;
    } catch (error) {
      this.notify(/** @type {Error | undefined} */ (error)?.message || String(error));
      return false;
    }
  }
  async refreshDrafts() {
    try {
      const result = await this.c.request("draft-list");
      this.recoverableDrafts = result.drafts || [];
      if (!this.host.hidden && this.session.view.kind === "page") this.render();
    } catch { /* Draft availability must not block the library. */ }
  }
  /** @param {DraftRecord} record */
  async restoreDraft(record) {
    this.drafts ??= new EditorDraftSession((op, data) => this.c.request(op, data), (/** @type {Error} */ error) => this.notify(error.message));
    const restored = await this.drafts.restore(record);
    if (!this.c.summary.themes[record.id]) {
      const document = structuredClone(/** @type {ThemeDocument} */ (restored.document));
      document.manifest.id = "local." + crypto.randomUUID();
      await this.c.update("create", { document });
      await this.drafts.clear();
      await this.load(document.manifest.id);
    } else {
      this.selected = record.id;
      this.doc = /** @type {ThemeDocument} */ (restored.document);
      this.baseRevision = /** @type {number} */ (restored.baseRevision);
      this.profile = restored.editor?.profile || this.doc.manifest.defaultProfile;
      this.history = [];
      this.redo = [];
      this.dirty = true;
      this.scheduleDraft();
    }
    this.detail = true;
    await this.refreshDrafts();
    this.render();
  }
  /** @param {string} id */
  async load(id) {
    /** @type {number} */
    const generation = this.loadGeneration = (this.loadGeneration || 0) + 1;
    await this.stopDraft();
    const snapshot = await this.c.request("read-snapshot", { id });
    if (generation !== this.loadGeneration) return false;
    this.selected = id;
    this.doc = snapshot.document;
    this.baseRevision = snapshot.revision;
    this.dirty = false;
    this.history = [];
    this.redo = [];
    this.profile = this.doc.manifest.defaultProfile;
    return true;
  }
  /** @returns {ThemeDocument} */
  builtin() {
    const id = "local." + crypto.randomUUID();
    return {
      manifest: {
        format: "coskin.theme",
        formatVersion: 1,
        id,
        name: t("panel.newTheme"),
        version: "0.1.0",
        author: { name: t("panel.user") },
        engine: { minVersion: "0.1.0" },
        requirements: { required: [], optional: [] },
        entry: "theme.json",
        defaultProfile: "default",
        files: [],
      },
      theme: {
        profiles: [{ id: "default", name: t("panel.base"), rules: [] }],
      },
      assets: {},
    };
  }
  /** @param {{ name: string, author: string, description?: string }} [metadata] */
  async create(metadata) {
    if (!metadata) {
      this.metadataMode = "create";
      this.render();
      return;
    }
    this.doc = this.builtin();
    this.doc.manifest.name = metadata.name;
    this.doc.manifest.author.name = metadata.author;
    if (metadata.description)
      this.doc.manifest.description = metadata.description;
    await this.c.update("create", { document: this.doc });
    await this.load(this.doc.manifest.id);
    this.session.finish();
    this.detail = true;
    this.modeLayout.update(false);
  }
  async duplicate() {
    const doc = structuredClone(this.doc);
    const metadata = this.c.summary.organization?.themes[/** @type {string} */ (this.selected)];
    doc.manifest.id = "local." + crypto.randomUUID();
    doc.manifest.name += " " + t("duplicate");
    await this.c.update("create", {
      document: doc,
      ...(metadata ? { metadata: structuredClone(metadata) } : {}),
    });
    await this.load(doc.manifest.id);
  }
  /**
   * @param {() => void} fn
   * @param {ChangeOptions} [options]
   */
  change(fn, options = {}) {
    const previous = structuredClone(this.doc);
    try {
      fn();
      const target = options.target ?? this.target;
      const item = Object.hasOwn(options, "item")
        ? options.item
        : this.targetItem;
      const profile = options.profile ?? this.profile;
      if (
        !item &&
        ["sidebar.project-row", "sidebar.thread-row"].includes(/** @type {string} */ (target)) &&
        options.clearAllExceptions === true
      ) {
        for (const rule of this.doc.localOverrides?.[profile] || [])
          if (rule.target === target)
            delete rule.states[options.state || this.state || "base"];
      }
      this.declare();
      validateTheme(this.doc.theme, Object.keys(this.doc.assets));
      for (const [profile, rules] of Object.entries(
        this.doc.localOverrides || {},
      ))
        validateTheme(
          {
            profiles: [{ id: profile, name: t("panel.individual"), rules }],
            customEffects: this.doc.theme.customEffects,
          },
          Object.keys(this.doc.assets),
          true,
        );
    } catch (error) {
      this.doc = previous;
      throw error;
    }
    this.history.push(previous);
    if (this.history.length > 100) this.history.shift();
    this.redo = [];
    this.dirty = true;
    this.declare();
    if (options.preview !== false) this.preview();
    this.scheduleDraft();
  }
  scheduleDraft() {
    this.drafts ??= new EditorDraftSession((op, data) => this.c.request(op, data), (/** @type {Error} */ error) => this.notify(error.message));
    this.drafts.changed({
      id: /** @type {string} */ (this.selected),
      baseRevision: this.baseRevision,
      document: structuredClone(this.doc),
      editor: { profile: this.profile },
    });
  }
  declare() {
    const required = new Set(this.doc.manifest.requirements?.required || []);
    const optional = new Set(this.doc.manifest.requirements?.optional || []);
    const used = new Set();
    for (const p of this.doc.theme.profiles)
      for (const r of p.rules) {
        used.add("target:" + r.target);
        for (const s of Object.values(r.states))
          for (const effects of Object.values(s.motion?.events || {}))
            for (const e of effects) used.add("effect:" + e.effect + "@1");
      }
    this.doc.manifest.requirements = {
      required: [...used].filter((id) => required.has(id) || !optional.has(id)),
      optional: [...used].filter((id) => optional.has(id) && !required.has(id)),
    };
  }
  preview() {
    this.c.preview = { document: this.doc, profile: this.profile };
    this.c.render();
  }
  async save() {
    await this.stopDraft();
    const generation = this.drafts?.generation;
    const document = structuredClone(this.doc);
    /** @type {{ revision: number }} */
    const result = await this.c.update("save", {
      document,
      baseRevision: this.baseRevision,
    });
    this.baseRevision = result.revision;
    this.drafts?.committed(this.selected, result.revision);
    this.dirty = !!this.drafts && this.drafts.generation !== generation;
    if (this.dirty) this.scheduleDraft();
    else try { await this.drafts?.clear(generation); }
    catch (error) { this.notify(/** @type {Error} */ (error).message); }
    this.message = t("panel.saved");
  }
  async apply() {
    this.c.stopReplay(false);
    const wasPreviewing = this.session.previewing;
    if (this.dirty) await this.save();
    await this.c.update("apply", {
      id: this.selected,
      revision: this.baseRevision,
      profile: this.profile,
      ...this.scopeData(),
    });
    this.c.preview = null;
    this.previewBar.hidden = true;
    this.c.render();
    this.message = t("panel.applied");
    if (wasPreviewing) {
      this.session.finish();
      this.modeLayout.update(false);
      this.openPage();
    }
  }
  async cancel() {
    this.c.stopReplay(false);
    await this.stopDraft();
    await this.drafts?.clear();
    this.c.preview = null;
    await this.load(/** @type {string} */ (this.selected));
    this.c.render();
    this.message = t("panel.restored");
  }
  /** @param {File} file */
  async importFile(file) {
    await uploadFile(this.c, file, "import");
    this.c.summary = await this.c.request("list");
    this.message = t("panel.imported");
  }
  async export() {
    if (this.c.summary?.themeExportAvailable) {
      await this.c.request("theme-export-save", {
        id: this.selected,
        revision: this.baseRevision,
      });
      return;
    }
    const result = await this.c.request("export", {
      chunked: true,
      largeChunks: true,
      id: this.selected,
      revision: this.baseRevision,
    });
    const bytes = await downloadBytes(this.c, result);
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/octet-stream" }),
    );
    const a = h("a", {
      download: this.doc.manifest.name + ".coskin",
      href: url,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  render() {
    const previousSection = this.shadow.querySelector("section");
    // Disposing previews can shrink the old page and clamp its scroll position.
    if (
      previousSection &&
      previousSection.getAttribute("data-library-page") !== null
    )
      this.libraryScrollPosition = previousSection.scrollTop;
    this.modeLayout.update(this.editing || this.session.previewing);
    this.editToolbar.update();
    this.previewToolbar.update();
    this.host.dataset.theme = document.documentElement.dataset.theme || "dark";
    for (const dispose of this.pageResources) dispose();
    this.pageResources = [];
    const library =
      !this.editing &&
      !this.detail &&
      !this.settingsOpen &&
      !this.downloadsOpen &&
      !this.metadataMode &&
      !this.deleteConfirm &&
      !this.closePrompt;
    const scrollTop = this.libraryScrollTop ?? this.libraryScrollPosition ?? 0;
    this.libraryScrollTop = undefined;
    previousSection?.remove();
    const section = h("section", {
      "aria-label": this.editing ? t("panel.editorTitle") : text.title,
    });
    if (library) section.setAttribute("data-library-page", "");
    if (this.messagePending) this.notify(this.message);
    if (this.closePrompt) {
      section.append(
        h("p", { text: t("panel.dirty") }),
        h("div", { class: "row" }, [
          this.button(t("panel.saveClose"), async () => {
            await this.save();
            this.closePrompt = false;
            await this.exitEdit();
          }),
          this.button(t("panel.discardClose"), async () => {
            await this.cancel();
            this.closePrompt = false;
            await this.exitEdit();
          }),
          this.button(t("panel.continueEditing"), () => {
            this.closePrompt = false;
            this.pendingNavigation = null;
          }),
        ]),
      );
      this.shadow.append(section);
      return;
    }
    if (!this.editing) {
      if (this.downloadsOpen) backgroundDownloadsPage(this, section);
      else if (this.settingsOpen) settingsPage(this, section);
      else if (this.detail && this.doc) detailPage(this, section);
      else this.library(section);
    } else this.editor(section);
    if (this.deleteConfirm) section.append(this.deleteDialog());
    this.shadow.append(section);
    if (library) section.scrollTop = scrollTop;
  }
  /** @param {HTMLElement} section */
  library(section) {
    galleryPage(this, section);
  }
  /** A modal over the page that names the theme, instead of replacing the page with one sentence. */
  deleteDialog() {
    const id = this.deleteConfirm;
    const name = (id && this.c.summary.themes?.[id]?.name) || (this.selected === id ? this.doc?.manifest.name : "") || "";
    const confirm = this.button(t("delete"), async () => {
      await this.c.update("delete", { id, releaseBindings: true });
      if (this.selected === id) {
        this.selected = null;
        this.doc = /** @type {ThemeDocument} */ (/** @type {unknown} */ (null));
        this.detail = false;
      }
      this.deleteConfirm = null;
    });
    confirm.className = "danger-primary";
    confirm.setAttribute("data-library-focus", "delete-confirm");
    const cancel = this.button(t("panel.cancel"), () => (this.deleteConfirm = null));
    cancel.setAttribute("data-library-focus", "delete-cancel");
    return libraryDialog(this, {
      key: "delete-theme",
      title: name ? `${t("delete")}: ${name}` : t("delete"),
      content: h("div", { class: "delete-dialog-body" }, [
        h("p", { text: t("panel.deletePrompt") }),
        h("div", { class: "row delete-dialog-actions" }, [cancel, confirm]),
      ]),
      // Safe default: Enter on an accidental open cancels.
      initialFocus: "delete-cancel",
      close: () => (this.deleteConfirm = null),
    });
  }
  /** @returns {ThemeState} The editable state of the selected rule, created when missing. */
  rule() {
    const profile = /** @type {import("../core/contracts.ts").Profile} */ (this.doc.theme.profiles.find((p) => p.id === this.profile));
    let rules = profile.rules;
    if (this.targetItem) {
      this.doc.localOverrides ??= {};
      this.doc.localOverrides[this.profile] ??= [];
      rules = this.doc.localOverrides[this.profile];
    }
    let rule = rules.find(
      (r) =>
        r.target === (this.target || "main.surface") &&
        (!this.targetItem || r.item === this.targetItem),
    );
    if (!rule) {
      rule = {
        id: "rule-" + crypto.randomUUID(),
        target: this.target || "main.surface",
        states: {},
      };
      if (this.targetItem) rule.item = this.targetItem;
      rules.push(rule);
    }
    const state = this.state || "base";
    rule.states[state] ??= { style: {} };
    return /** @type {ThemeState} */ (rule.states[state]);
  }
  /** @param {HTMLElement} section */
  editor(section) {
    editorContext(this, section);
  }
  dispose() {
    this.drafts?.dispose();
    clearTimeout(this.noticeTimer);
    this.contextAbort?.abort();
    this.modeLayout.dispose();
    this.pageCleanup?.();
    for (const dispose of this.pageResources) dispose();
    disposePreviews();
    this.editBar.remove();
    this.previewBar.remove();
    this.c.adapter.disposeEntry();
    this.entry.remove();
    this.host.remove();
  }
}
