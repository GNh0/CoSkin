// Windows. Exercise the real binary and verify the generated adapter contracts.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  const kept = join(temp, "preserved");
  run("--preserve", kept, join(first, zip), "--profile", "default");
  const missing = spawnSync(
    bin,
    ["--inspect", join(first, zip), "--profile", "absent"],
    { windowsHide: true, timeout: 10000 },
  );
  assert.equal(missing.status, 1);
  assert.deepEqual(
    readFileSync(join(kept, zip)),
    readFileSync(join(first, zip)),
  );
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
  assert(svg.length <= 131072 && svg.includes("<path "));
  assert.doesNotMatch(svg, /data:|href=|<image|<script/i);
  assert.equal(json("Antigravity/plugin.json").logo, "assets/coskin.svg");
  assert(read("Antigravity/assets/coskin.svg").includes("<svg"));
  await handlers.get("coskin-off")(api);
  assert.equal(calls.at(-1), null);
  console.log(
    "Six adapter exports, static and preserved v1 round trips and Claude callback simulation passed.",
  );
  // The real Backdrop validator rejects several otherwise valid SVG constructs.
  // Exercise the generated mod in Claude's own offline engine on release hosts.
  if (process.argv.includes("--claude")) {
    const plugin = join(first, "Claude");
    copyFileSync(
      new URL("./claude.test.ts", import.meta.url),
      join(plugin, "theme.test.ts"),
    );
    const check = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; $cli=Get-Command claude -CommandType Application | Select-Object -First 1; & $cli.Source plugin test .; exit $LASTEXITCODE",
      ],
      {
        cwd: plugin,
        encoding: "utf8",
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: join(temp, "config"),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
        windowsHide: true,
        timeout: 30000,
      },
    );
    console.log(check.stdout);
    assert.equal(check.status, 0, check.stderr || check.error?.message);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
