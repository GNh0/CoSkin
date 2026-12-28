// @ts-check
import { settingsPage } from "./runtime-settings.js";
import { createModeLayout } from "./mode-layout.js";
import { defaultTargetSelection } from "../core/target-scope.ts";
import { uploadFile, downloadBytes } from "./file-transfer.js";
import { createModeToolbar } from "./mode-toolbar.js";
import { mark } from "./page-styles.js";
import { adoptUiStyles } from "./ui-styles.js";
import { UiSession } from "../core/ui-session.ts";
import { t } from "./messages.js";
import { editorContext } from "./editor-context.js";
import { initialEditorTarget } from "./editor-model.js";
import { galleryPage } from "./gallery.js";
import { detailPage } from "./detail.js";
import { backgroundDownloadsPage } from "./background-downloads.js";
import { disposePreviews, trimPreviews } from "./previews.js";
import { text } from "./strings.js";
import { declareCapabilities, validateRules } from "../core/theme-document.ts";
import { h } from "./components.js";
import { nativeNavigationTarget } from "./adapter.js";
import { libraryDialog } from "./library-organization.js";
import { EditorDraftSession } from "./editor-draft-session.js";
import { guardTrustedInput } from "./trusted-input.js";
/** @typedef {import("../core/contracts.ts").ThemeDocument} ThemeDocument */
/** @typedef {import("../core/contracts.ts").StateName} StateName */
/** @typedef {import("../core/contracts.ts").ThemeState} ThemeState */
/** @typedef {import("./editor-draft-session.js").DraftRecord} DraftRecord */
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
    this.modeLayout = createModeLayout();
    /** @type {WeakMap<ThemeDocument, Partial<Pick<Panel, "target" | "targetItem" | "pickedItem" | "state">>>} Target selection to restore with each undo entry. */
    this.scopeUndo = new WeakMap();
    this.entry = h("button", {
      "aria-label": text.entry,
      title: text.entry,
      type: "button",
      onclick: () => this.toggle(),
    });
    this.entry.append(h("img", { src: mark, alt: "", width: 24, height: 24 }));
    this.entry.dataset.coskinUi = "";
    Object.assign(this.entry.style, {
      display: "grid",
      placeItems: "center",
      padding: "0",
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
          this.pendingNavigation = /** @type {HTMLElement | null} */ (target);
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
    if (!this.settingsOpen) this.refreshDrafts();
  }
  releasePage() {
    const section = this.shadow.querySelector("section");
    if (section?.getAttribute("data-library-page") != null) this.libraryScrollPosition = section.scrollTop;
    for (const dispose of this.pageResources) dispose();
    this.pageResources = [];
    section?.remove();
  }
  closePage() {
    this.releasePage();
    this.c.catalog = undefined;
    trimPreviews(6);
    this.entry.removeAttribute("aria-current");
    this.entry.style.background = "transparent";
    if (this.session.view.kind === "page") this.session.hide();
    this.pageCleanup?.();
    if (this.pageCleanup) this.c.schedule();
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
        this.message = e instanceof Error ? e.message : String(e);
      } finally {
        this.busy = false;
      }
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
    const e = h("button", {
      type: "button",
      text: label,
      onclick: this.action(fn),
    });
    e.disabled = disabled || !!this.busy;
    return e;
  }
  scope() {
    const row = h("div", { class: "scope-control" });
    const context = this.c.adapter.context();
    const select = h("select", { "aria-label": t("scope") });
    for (const [value, label] of [
      ["global", t("global")],
      ["project", t("project")],
      ["thread", t("thread")],
    ]) {
      const opt = h("option", { value, text: label });
      opt.disabled = value !== "global" && !context[/** @type {"thread" | "project"} */ (value)];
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
    return { scope, contextId: scope === "global" ? undefined : this.c.adapter.context()[/** @type {"thread" | "project"} */ (scope)] };
  }
  get draftSession() {
    return this.drafts ??= new EditorDraftSession((op, data) => this.c.request(op, data), error => this.notify(error.message));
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
      if (!this.host.hidden && !this.settingsOpen && this.session.view.kind === "page") this.render();
    } catch { /* Draft availability must not block the library. */ }
  }
  /** @param {DraftRecord} record */
  async restoreDraft(record) {
    const restored = await this.draftSession.restore(record);
    if (!this.c.summary.themes[record.id]) {
      const document = structuredClone(/** @type {ThemeDocument} */ (restored.document));
      document.manifest.id = "local." + crypto.randomUUID();
      await this.c.update("create", { document });
      await this.draftSession.clear();
      if (!await this.load(document.manifest.id)) return;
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
    if (generation !== this.loadGeneration || this.c.disposed) return false;
    const { document, revision } = await this.c.request("read-snapshot", { id });
    if (generation !== this.loadGeneration || this.c.disposed) return false;
    // Resolve the profile first. Even a malformed reply must leave the previous document intact.
    Object.assign(this, {
      profile: document.manifest.defaultProfile, doc: document, selected: id,
      baseRevision: revision, dirty: false, history: [], redo: [],
    });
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
    const document = this.builtin();
    document.manifest.name = metadata.name;
    document.manifest.author.name = metadata.author;
    if (metadata.description) document.manifest.description = metadata.description;
    await this.c.update("create", { document });
    if (!await this.load(document.manifest.id)) return;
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
      validateRules(this.doc);
    } catch (error) {
      this.doc = previous;
      throw error;
    }
    this.history.push(previous);
    if (this.history.length > 100) this.history.shift();
    this.redo = [];
    this.dirty = true;
    if (options.preview !== false) this.preview();
    this.scheduleDraft();
  }
  scheduleDraft() {
    this.draftSession.changed({
      id: /** @type {string} */ (this.selected),
      baseRevision: this.baseRevision,
      document: this.doc, // EditorDraftSession snapshots before queuing.
      editor: { profile: this.profile },
    });
  }
  declare() {
    declareCapabilities(this.doc);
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
    if (!await this.load(/** @type {string} */ (this.selected))) return;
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
    // A completed background action must not rebuild a library the user closed.
    if (this.host.hidden) return;
    this.releasePage();
    this.modeLayout.update(this.editing || this.session.previewing);
    this.editToolbar.update();
    this.previewToolbar.update();
    this.host.dataset.theme = document.documentElement.dataset.theme || "dark";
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
