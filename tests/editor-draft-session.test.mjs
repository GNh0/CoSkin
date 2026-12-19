import test from "node:test";
import assert from "node:assert/strict";
import { EditorDraftSession } from "../src/renderer/editor-draft-session.js";
const snapshot = (revision = 1, value = "first") => ({ id: "local.fixture", baseRevision: revision, document: { value }, editor: { profile: "default" } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test("draft writes serialize snapshots and retain edits made during an earlier write", async t => {
  const entered = deferred(), blocked = deferred(), writes = [];
  const session = new EditorDraftSession(async (op, data) => {
    if (op === "draft-open") return { ...data, draftId: "first", generation: 0 };
    if (op === "draft") { writes.push(structuredClone(data)); if (writes.length === 1) { entered.resolve(); await blocked.promise; } }
    return {};
  }, () => {}, 60_000);
  t.after(() => session.dispose());
  session.changed(snapshot()); const first = session.flush(); await entered.promise;
  session.changed(snapshot(1, "second")); const second = session.flush(); blocked.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(writes.map(write => [write.generation, write.document.value]), [[1, "first"], [2, "second"]]);
  assert.equal(await session.clear(1), false);
  assert.equal(session.latest.document.value, "second");
});

test("committed drafts clear only after the new revision's draft is saved", async t => {
  const calls = []; let id = 0;
  const session = new EditorDraftSession(async (op, data) => { calls.push([op, data]); return op === "draft-open" ? { ...data, draftId: String(++id), generation: 0 } : {}; }, () => {}, 60_000);
  t.after(() => session.dispose());
  session.changed(snapshot()); await session.flush(); session.committed("local.fixture", 2);
  session.changed(snapshot(2, "new edit")); await session.flush();
  assert.deepEqual(calls.map(([op]) => op), ["draft-open", "draft", "draft-open", "draft", "draft-clear"]);
  assert.equal(calls.at(-1)[1].draftId, "1");
});

test("a late restore cannot overwrite edits made while recovery is pending", async t => {
  const entered = deferred(), blocked = deferred(), calls = [];
  const session = new EditorDraftSession(async (op, data) => {
    calls.push([op, data]);
    if (op === "draft-open") { entered.resolve(); await blocked.promise; return { ...data, draftId: "restored", generation: 5 }; }
    return {};
  }, () => {}, 60_000);
  t.after(() => session.dispose());
  const restoring = session.restore({ id: "local.fixture", baseRevision: 1, draftId: "restored" });
  await entered.promise; session.changed(snapshot(1, "current")); blocked.resolve();
  await assert.rejects(restoring, /복구를 취소/);
  assert.equal(session.latest.document.value, "current");
  assert.equal(calls.at(-1)[0], "draft-detach");
});

test("a failed restore does not poison a retry with no intervening edits", async () => {
  let attempts = 0;
  const session = new EditorDraftSession(async () => {
    if (++attempts === 1) throw Error("offline");
    return { draftId: "valid", generation: 3 };
  });
  const record = { id: "local.fixture", baseRevision: 1, draftId: "valid" };
  await assert.rejects(session.restore(record), /offline/);
  assert.equal((await session.restore(record)).draftId, "valid");
  assert.equal(session.persisted, 3);
});
