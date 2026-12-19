import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

test("실제 미디어 재생기는 스크롤 정지와 맞춤·크기 변경에서 캔버스 및 현재 프레임을 보존한다", async () => {
  const bundle = await build({
    entryPoints: ["src/renderer/media.js"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    plugins: [
      {
        name: "unused-worker-payload",
        setup(builder) {
          builder.onResolve({ filter: /gif-worker\.json$/ }, () => ({
            path: "worker",
            namespace: "test-worker",
          }));
          builder.onLoad({ filter: /.*/, namespace: "test-worker" }, () => ({
            contents: 'export default ""',
            loader: "js",
          }));
          builder.onResolve({ filter: /.*/ }, (args) => ({
            path: args.importer
              ? path.posix.normalize(
                  path.posix.join(path.posix.dirname(args.importer), args.path),
                )
              : args.path,
            namespace: "test-source",
          }));
          builder.onLoad(
            { filter: /.*/, namespace: "test-source" },
            (args) => ({
              contents: fs.readFileSync(
                path.join(process.cwd(), args.path),
                "utf8",
              ),
              loader: args.path.endsWith(".ts") ? "ts" : args.path.endsWith(".json") ? "json" : "js",
            }),
          );
        },
      },
    ],
  });
  let now = 0,
    draws = 0,
    timerId = 0;
  const timers = new Map();
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ({
      clearRect() {},
      drawImage() {
        draws++;
      },
    }),
    remove() {},
  };
  const context = vm.createContext({
    module: { exports: {} },
    document: { createElement: () => canvas },
    performance: { now: () => now },
    setTimeout: (callback) => {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  new vm.Script(bundle.outputFiles[0].text).runInContext(context);
  const { MediaPlayer } = context.module.exports;
  let width = 100;
  const parent = {
    getBoundingClientRect: () => ({ width, height: 30 }),
    append() {},
  };
  const media = {
    width: 100,
    height: 30,
    frames: [
      { image: {}, delay: 100 },
      { image: {}, delay: 100 },
    ],
    loops: 0,
  };
  const player = new MediaPlayer(media, parent, "cover", { x: 0.5, y: 0.5 });
  player.setPlaying(true);
  now = 100;
  const tick = [...timers.values()][0];
  timers.clear();
  tick();
  assert.equal(player.index, 1);
  const before = draws;
  player.pause(true);
  now = 1100;
  assert.equal(timers.size, 0);
  assert.equal(draws, before);
  player.setVisible(false);
  player.pause(true);
  player.setVisible(true);
  assert.equal(
    timers.size,
    0,
    "최소화와 스크롤 정지가 겹치면 두 조건이 모두 풀릴 때 재개",
  );
  player.pause(false);
  assert.equal(player.index, 1, "최소화 복원에서 첫 프레임으로 돌아가지 않음");
  player.pause(false);
  assert.equal(player.index, 1);
  assert.equal(draws, before);
  player.updateAppearance("cover", { x: 0.5, y: 0.5 });
  assert.equal(draws, before);
  player.updateAppearance("contain", { x: 0.5, y: 0.5 });
  assert.equal(player.index, 1);
  width = 200;
  player.resize();
  assert.equal(player.canvas, canvas);
  assert.equal(canvas.width, 200);
  assert.equal(player.index, 1);
  const row = new MediaPlayer(media, parent);
  row.setPlaying(true);
  row.pause(true);
  assert.equal(timers.size, 1);
  now = 1200;
  const sharedTick = [...timers.values()][0];
  timers.clear();
  sharedTick();
  assert.equal(player.index, 0, "행 정지 동안 동일 GIF의 배경 시계는 진행");
  assert.equal(timers.size, 1, "공유 미디어는 단일 시계를 유지");
  row.dispose();
  player.dispose();
  assert.equal(timers.size, 0);
});

async function loadMediaModule(globals) {
  const bundle = await build({
    entryPoints: ["src/renderer/media.js"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    plugins: [
      {
        name: "unused-worker-payload",
        setup(builder) {
          builder.onResolve({ filter: /gif-worker\.json$/ }, () => ({
            path: "worker",
            namespace: "test-worker",
          }));
          builder.onLoad({ filter: /.*/, namespace: "test-worker" }, () => ({
            contents: 'export default ""',
            loader: "js",
          }));
        },
      },
    ],
  });
  const context = vm.createContext({ module: { exports: {} }, ...globals });
  new vm.Script(bundle.outputFiles[0].text).runInContext(context);
  return context.module.exports;
}

test("fit: tile repeats the image at its own size instead of scaling it like contain", async () => {
  const calls = [];
  const makeContext = (pattern) => ({
    clearRect() {},
    drawImage: (...args) => calls.push(["drawImage", ...args.slice(1)]),
    createPattern: pattern ? () => pattern : undefined,
    fillRect: (...args) => calls.push(["fillRect", ...args]),
  });
  let pattern = null;
  const canvas = { width: 0, height: 0, style: {}, remove() {}, getContext: () => makeContext(pattern) };
  const { MediaPlayer } = await loadMediaModule({
    document: { createElement: () => canvas },
    performance: { now: () => 0 },
    setTimeout: () => 1,
    clearTimeout() {},
    DOMMatrix: class { constructor(values) { this.values = values; } },
  });
  const parent = { getBoundingClientRect: () => ({ width: 100, height: 50 }), append() {} };
  const media = { width: 40, height: 20, frames: [{ image: {}, delay: 0 }], loops: 0 };

  const loop = new MediaPlayer(media, parent, "tile", { x: 0, y: 0 });
  const tiles = calls.filter(([kind]) => kind === "drawImage");
  assert.equal(tiles.length, 3 * 3, "100x50 canvas holds 3x3 tiles of 40x20");
  assert.deepEqual(tiles[0], ["drawImage", 0, 0, 40, 20]);
  assert.ok(tiles.every(([, , , w, h]) => w === 40 && h === 20), "tiles keep the image size");
  loop.dispose();

  calls.length = 0;
  const transforms = [];
  pattern = { setTransform: (matrix) => transforms.push(matrix.values) };
  const centred = new MediaPlayer(media, parent, "tile", { x: 0.5, y: 0.5 });
  assert.deepEqual(calls, [["fillRect", 0, 0, 100, 50]], "pattern fill when the canvas supports it");
  assert.deepEqual([...transforms[0]], [1, 0, 0, 1, -10, -5], "centred tiles start half a tile off the edge");
  centred.updateAppearance("contain", { x: 0.5, y: 0.5 });
  assert.equal(calls.at(-1)[0], "drawImage", "switching away from tile draws one fitted image");
  centred.dispose();
});

test("fit: tile keeps the same tile size and anchor for a downscaled poster and the playing video", async () => {
  const transforms = [];
  const pattern = { setTransform: (matrix) => transforms.push([...matrix.values]) };
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    remove() {},
    getContext: () => ({ clearRect() {}, drawImage() {}, createPattern: () => pattern, fillRect() {} }),
  };
  const { MediaPlayer, sourceSize } = await loadMediaModule({
    document: { createElement: () => canvas },
    performance: { now: () => 0 },
    setTimeout: () => 1,
    clearTimeout() {},
    DOMMatrix: class { constructor(values) { this.values = values; } },
  });
  // A 4K video whose still frame was decoded at 1920x1080.
  const poster = { width: 1920, height: 1080 };
  const media = { width: 3840, height: 2160, frames: [{ image: poster, delay: 0 }], loops: 0 };
  const parent = { getBoundingClientRect: () => ({ width: 1000, height: 800 }), append() {} };
  const player = new MediaPlayer(media, parent, "tile", { x: 0.5, y: 0.5 });
  const video = { videoWidth: 3840, videoHeight: 2160, width: 0, height: 0 };
  player.paintFitted(player.context, video, canvas.width, canvas.height);
  const [still, playing] = transforms;
  // Drawn size on the canvas = source size x scale: identical before and after playback.
  assert.deepEqual([poster.width * still[0], poster.height * still[3]], [video.videoWidth * playing[0], video.videoHeight * playing[3]]);
  assert.deepEqual([still[4], still[5]], [playing[4], playing[5]], "same anchor for the still frame and the video");
  const ratio = canvas.width / 1000;
  assert.ok(Math.abs(poster.width * still[0] - 3840 * ratio) < 1e-6, "the logical tile is the media size");
  assert.deepEqual([...sourceSize({}, media)], [3840, 2160]);
  assert.deepEqual([...sourceSize({ videoWidth: 0, videoHeight: 0, width: 0, height: 0 }, media)], [3840, 2160]);
  player.dispose();
});

test("shared GIF clocks sleep with the last paused viewer and wake at the earliest deadline", async () => {
  let now = 0, next = 0;
  const timers = new Map();
  const { MediaPlayer } = await loadMediaModule({
    document: { createElement: () => ({ style: {}, remove() {}, getContext: () => ({ drawImage() {}, clearRect() {} }) }) },
    performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(next, { fn, ms }); return next++; },
    clearTimeout: id => timers.delete(id),
  });
  const tick = delay => {
    assert.equal(timers.size, 1);
    const [{ fn, ms }] = timers.values();
    assert.equal(ms, delay);
    timers.clear();
    now += delay;
    fn();
  };
  const parent = { append() {}, getBoundingClientRect: () => ({ width: 20, height: 20 }) };
  const gif = delay => ({ width: 20, height: 20, loops: 1, frames: [{ image: {}, delay }, { image: {}, delay }] });
  const shared = gif(100);
  const a = new MediaPlayer(shared, parent), b = new MediaPlayer(shared, parent);
  a.setPlaying(true);
  b.setPlaying(true);
  b.pause(true);
  a.dispose();
  assert.equal(timers.size, 0);
  now = 1000;
  b.pause(false);
  const fast = new MediaPlayer(gif(20), parent);
  fast.setPlaying(true);
  tick(20);
  assert.equal(fast.index, 1);
  assert.equal(b.index, 0);
  tick(20);
  assert.equal(fast.index, 1);
  tick(60);
  assert.equal(b.index, 1);
  tick(100);
  assert.equal(timers.size, 0);
  assert.equal(b.index, 1);
  b.dispose();
  fast.dispose();
});
