import { strict as assert } from "node:assert";
import { test } from "node:test";
import { summarize } from "./soak.mjs";

const run = [
  "test live::tests::real_window ... 9ms Loading",
  "215ms Showing(1)",
  "live ms=0 frames=1 changed=0 missing=0 gap=0",
  "live ms=4967 frames=100 changed=99 missing=0 gap=70",
  "live ms=9965 frames=200 changed=199 missing=0 gap=70",
  "ok", "test result: ok. 1 passed; 0 failed; 0 ignored;",
].join("\r\n");
test("a complete trace passes with CRLF or LF", () => {
  for (const log of [run, run.replaceAll("\r", "")])
    assert.deepEqual(summarize(log, 10).failures, []);
});
test("a transient loss, stale pixels or a broken trace cannot pass", () => {
  for (const [before, after, reason] of [
    ["215ms Showing(1)", "215ms Showing(1)\n1s Paused\n2s Showing(1)", "lost display"],
    ["215ms Showing(1)", "215ms Showing(1)\n1s Locating\n2s Showing(1)", "lost display"],
    ["missing=0", "missing=1", "window mismatch"],
    ["changed=199", "changed=99", "unchanged pixels"],
    ["gap=70", "gap=1500", "frame gap over one second"],
    ["frames=100", "frames=20", "inconsistent trace"],
    ["test result: ok", "timeout", "test did not finish"],
  ]) assert.ok(summarize(run.replace(before, after), 10).failures.includes(reason), reason);
  assert.ok(summarize(run, 60).failures.includes("short playback"));
  assert.ok(summarize("", 10).failures.includes("never displayed"));
});
