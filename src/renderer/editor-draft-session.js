// @ts-check
// One owner for autosave timers, serialized writes, and the server's editing handle.
/** @typedef {import("../core/contracts.ts").ThemeDocument} ThemeDocument */
/**
 * @typedef {object} DraftSnapshot
 * @property {string} id
 * @property {number} baseRevision
 * @property {ThemeDocument} document
 * @property {{ profile?: string }} [editor]
 */
/**
 * Host draft handle (`draft-open` reply); restored handles also carry the draft.
 * @typedef {object} DraftHandle
 * @property {string} draftId
 * @property {string} [id]
 * @property {number} [baseRevision]
 * @property {number} [generation]
 * @property {ThemeDocument} [document]
 * @property {{ profile?: string }} [editor]
 */
/**
 * A recoverable draft as listed by `draft-list`.
 * @typedef {object} DraftRecord
 * @property {string} id
 * @property {string} draftId
 * @property {number} [baseRevision]
 * @property {string} [name]
 * @property {boolean} [active]
 */
/** @typedef {(op: string, data?: object) => Promise<any>} DraftRequest */
export class EditorDraftSession {
  /**
   * @param {DraftRequest} request
   * @param {(error: any) => void} [report]
   * @param {number} [delay]
   */
  constructor(request, report = () => {}, delay = 400) {
    this.request = request;
    this.report = report;
    this.delay = delay;
    this.generation = 0;
    this.persisted = 0;
    /** @type {Promise<unknown>} */
    this.queue = Promise.resolve();
    /** @type {DraftHandle[]} */
    this.obsolete = [];
    /** @type {DraftSnapshot | null | undefined} */
    this.latest;
    /** @type {DraftHandle | null | undefined} */
    this.handle;
    /** @type {{ id: string | null, revision: number } | undefined} */
    this.committedRevision;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.timer;
  }
  /** @param {DraftSnapshot} snapshot */
  changed(snapshot) {
    this.latest = structuredClone(snapshot);
    this.generation++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(this.report), this.delay);
  }
  async flush() {
    clearTimeout(this.timer);
    const snapshot = this.latest;
    const generation = this.generation;
    if (snapshot && generation > this.persisted) {
      this.queue = this.queue.catch(() => {}).then(async () => {
        if (generation <= this.persisted) return;
        if (!this.handle || this.handle.id !== snapshot.id || this.handle.baseRevision !== snapshot.baseRevision) {
          const previous = this.handle;
          this.handle = null;
          if (previous) {
            if (this.committedRevision?.id === snapshot.id && this.committedRevision.revision === snapshot.baseRevision && previous.id === snapshot.id)
              this.obsolete.push(previous);
            else await this.request("draft-detach", { draftId: previous.draftId });
          }
          this.handle = await this.request("draft-open", { id: snapshot.id, baseRevision: snapshot.baseRevision });
        }
        await this.request("draft", { draftId: /** @type {DraftHandle} */ (this.handle).draftId, generation, document: snapshot.document, editor: snapshot.editor });
        /** @type {DraftHandle} */ (this.handle).generation = generation;
        this.persisted = generation;
        for (const old of this.obsolete.splice(0))
          try { await this.request("draft-clear", { draftId: old.draftId, expectedGeneration: old.generation }); }
          catch { /* Keep the recoverable old draft if cleanup is unavailable. */ }
      });
    }
    await this.queue;
    return generation;
  }
  async clear(expected = this.generation) {
    clearTimeout(this.timer);
    await this.queue;
    if (expected !== this.generation) return false;
    const handle = this.handle;
    this.handle = null;
    if (handle)
      try { await this.request("draft-clear", { draftId: handle.draftId, expectedGeneration: handle.generation }); }
      catch (error) { if (!this.handle) this.handle = handle; throw error; }
    if (expected !== this.generation) return false;
    this.latest = null;
    this.persisted = expected;
    return true;
  }
  /**
   * @param {string | null} id
   * @param {number} revision
   */
  committed(id, revision) { this.committedRevision = { id, revision }; }
  /**
   * @param {DraftRecord} record
   * @returns {Promise<DraftHandle>}
   */
  async restore(record) {
    await this.flush();
    const generation = this.generation;
    const operation = this.queue.catch(() => {}).then(async () => {
      /** @type {DraftHandle} */
      const restored = await this.request("draft-open", { id: record.id, baseRevision: record.baseRevision, restoreDraftId: record.draftId });
      const checkCurrent = () => {
        if (generation !== this.generation) throw Error("편집 내용이 바뀌어 초안 복구를 취소했습니다.");
      };
      try {
        checkCurrent();
        if (this.handle && this.handle.draftId !== restored.draftId) {
          await this.request("draft-detach", { draftId: this.handle.draftId });
          this.handle = null;
          checkCurrent();
        }
      } catch (error) {
        if (this.handle?.draftId !== restored.draftId)
          await this.request("draft-detach", { draftId: restored.draftId }).catch(this.report);
        throw error;
      }
      this.handle = restored;
      this.generation = Math.max(this.generation + 1, /** @type {number} */ (restored.generation));
      this.persisted = this.generation;
      this.latest = null;
      return restored;
    });
    // The caller observes the error. A subsequent restore can still run.
    this.queue = operation.catch(() => {});
    return operation;
  }
  dispose() {
    clearTimeout(this.timer);
    // Cooperative shutdown flushes first. Abrupt closure retains the last completed autosave.
  }
}
