import assert from "node:assert/strict";
import test from "node:test";
import { rowRadius } from "../src/renderer/row-radius.js";

test("sidebar row decorations never round less than the native row", () => {
  assert.equal(rowRadius("sidebar.project-row", 6, "10px"), "10px");
  assert.equal(rowRadius("sidebar.thread-row", 5, "10px"), "10px");
  assert.equal(rowRadius("sidebar.thread-row", 14, "10px"), "14px");
  assert.equal(rowRadius("sidebar.project-row", 6, "auto"), "6px");
});

test("other targets keep the theme radius as authored", () => {
  assert.equal(rowRadius("composer.surface", 4, "24px"), "4px");
  assert.equal(rowRadius("sidebar.thread-preview", 0, "12px"), "0px");
});
