import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { assetRetryDelay } from "../src/renderer/asset-retry.js";

// layers.js pulls in the media stack; load it with media mocked (same approach
// as decoration-performance.test.mjs).
async function loadDecoration() {
  const bundle = await build({
    entryPoints: ["src/renderer/layers.js"],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    plugins: [
      {
        name: "isolated-decoration",
        setup(builder) {
          builder.onResolve({ filter: /media\.js$/ }, () => ({ path: "media", namespace: "mock-media" }));
          builder.onLoad({ filter: /.*/, namespace: "mock-media" }, () => ({
            contents: "export class MediaPlayer { dispose(){} }",
            loader: "js",
          }));
          builder.onResolve({ filter: /.*/ }, (args) => ({
            path: args.importer
              ? path.posix.normalize(path.posix.join(path.posix.dirname(args.importer), args.path))
              : args.path,
            namespace: "source",
          }));
          builder.onLoad({ filter: /.*/, namespace: "source" }, (args) => ({
            contents: fs.readFileSync(path.join(process.cwd(), args.path), "utf8"),
            loader: args.path.endsWith(".ts") ? "ts" : args.path.endsWith(".json") ? "json" : "js",
          }));
        },
      },
    ],
  });
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(bundle.outputFiles[0].text, context);
  return context.module.exports.Decoration;
}

test("a click without click effects leaves a running idle loop alone", async () => {
  const Decoration = await loadDecoration();
  let cancelled = 0;
  const fake = { cancel: () => cancelled++ };
  const motion = { mode: "effects", events: { idle: [{ layer: "background" }] } };
  Decoration.prototype.play.call(fake, motion, "click", false);
  assert.equal(cancelled, 0);
});

test("a blocked (reduced) click still stops motion", async () => {
  const Decoration = await loadDecoration();
  let cancelled = 0;
  const fake = { cancel: () => cancelled++ };
  Decoration.prototype.play.call(fake, { mode: "effects", events: {} }, "click", true);
  assert.equal(cancelled, 1);
});

test("failed asset loads back off instead of retrying every render", () => {
  assert.equal(assetRetryDelay(1), 5_000);
  assert.equal(assetRetryDelay(2), 10_000);
  assert.equal(assetRetryDelay(20), 300_000);
});
