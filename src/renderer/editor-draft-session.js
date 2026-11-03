// One owner for autosave timers, serialized writes, and the server's editing handle.
export class EditorDraftSession {
  constructor(request, report = () => {}, delay = 400) {
    this.request = request;
    this.report = report;
    this.delay = delay;
    this.generation = 0;
    this.persisted = 0;
    this.queue = Promise.resolve();
    this.obsolete = [];
  }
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
        await this.request("draft", { draftId: this.handle.draftId, generation, document: snapshot.document, editor: snapshot.editor });
        this.handle.generation = generation;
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
  committed(id, revision) { this.committedRevision = { id, revision }; }
  async restore(record) {
    await this.flush();
    const generation = this.generation;
    const operation = this.queue.catch(() => {}).then(async () => {
      const restored = await this.request("draft-open", { id: record.id, baseRevision: record.baseRevision, restoreDraftId: record.draftId });
      const cancelIfChanged = async () => {
        if (generation === this.generation) return;
        await this.request("draft-detach", { draftId: restored.draftId });
        throw Error("편집 내용이 바뀌어 초안 복구를 취소했습니다.");
      };
      await cancelIfChanged();
      const previous = this.handle;
      this.handle = null;
      if (previous) await this.request("draft-detach", { draftId: previous.draftId });
      await cancelIfChanged();
      this.handle = restored;
      this.generation = Math.max(this.generation + 1, restored.generation);
      this.persisted = this.generation;
      this.latest = null;
      return restored;
    });
    this.queue = operation;
    return operation;
  }
  dispose() {
    clearTimeout(this.timer);
    // Cooperative shutdown flushes first. Abrupt closure retains the last completed autosave.
  }
}
