// Windows. Exercise the real binary and verify the generated adapter contracts.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bin = resolve(process.argv[2]);
const icon = fileURLToPath(
  new URL("../../assets/coskin-preview.png", import.meta.url),
);
const temp = mkdtempSync(join(tmpdir(), "coskin-integration-"));
const first = join(temp, "demo");
const round = join(temp, "round");
function run(...args) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}
const read = (name) => readFileSync(join(first, name), "utf8");
const json = (name) => JSON.parse(read(name));
try {
  run("--scan");
  run("--export", first, icon);
  const zip = "Codex/CoSkin.coskin";
  run("--export", round, join(first, zip));
  assert.deepEqual(
    readFileSync(join(first, zip)),
    readFileSync(join(round, zip)),
  );
  assert.match(read("Codex/theme.txt"), /^codex-theme-v1:/);
  assert.equal(json("Orca/orca-plugin.json").execution, "data");
  assert.equal(
    json("Antigravity/themes/coskin.json").wallpapers.home.src,
    "assets/wall.png",
  );
  assert.match(json("T3/coskin.json").css, /--theme-background-image/);
  assert.match(read("Paseo/index.client.tsx"), /client\.addTheme/);

  const source = read("Claude/hooks/register.js");
  const { register } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
  const handlers = new Map();
  register((event, filter, handler) =>
    handlers.set(filter.command || event, handler || filter),
  );
  const calls = [];
  const api = {
    plugin: { name: "coskin" },
    ui: { resolve: () => ({ Svg: (v) => v }) },
    theme: {
      set: async (data) => {
        calls.push(data);
        return { isDrawn: true };
      },
      clear: async () => calls.push(null),
    },
    command: { register: async () => {} },
  };
  await handlers.get("session.start")(api, {}, () => {});
  assert.equal(calls.length, 0);
  await handlers.get("coskin")(api);
  assert.equal(calls[0].backdrop.scene, "coskin");
  const render = handlers.get("ui.render");
  assert.equal(
    await render(
      api,
      { props: { plugin: "another", scene: "coskin" } },
      () => "pass",
    ),
    "pass",
  );
  const svg = (
    await render(api, { props: { plugin: "coskin", scene: "coskin" } })
  ).source;
  assert(svg.length <= 131072 && svg.includes("data:image/jpeg;"));
  await handlers.get("coskin-off")(api);
  assert.equal(calls.at(-1), null);
  console.log(
    "Six adapter exports, static v1 round trip and Claude callback simulation passed.",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
