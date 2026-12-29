// Opt-in Windows integration test. Only evaluate the current build's own trace.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function summarize(log, seconds) {
  const showing = log.search(/\bShowing\([1-9]\d*\)/);
  const failures = new Set();
  if (showing < 0) failures.add("never displayed");
  else if (/\b(?:Waiting|Paused|Locating|Suspended|Error|Loading)\b/.test(log.slice(showing)))
    failures.add("lost display");
  if (!/test result: ok\. 1 passed; 0 failed;/.test(log))
    failures.add("test did not finish");
  let result;
  const trace = /^live ms=(\d+) frames=(\d+) changed=(\d+) missing=(\d+) gap=(\d+)\r?$/gm;
  for (const row of log.matchAll(trace)) {
    const [ms, frames, changed, missing, gap] = row.slice(1).map(Number);
    if (!result && (ms !== 0 || frames !== 1)) failures.add("incomplete trace");
    if (result && (ms < result.ms || frames < result.frames || changed < result.changed ||
      frames - result.frames > 100 || changed - result.changed > frames - result.frames))
      failures.add("inconsistent trace");
    if (result && ms - result.ms >= 1000 && changed === result.changed)
      failures.add("unchanged pixels");
    if (missing) failures.add("window mismatch");
    if (gap > 1000) failures.add("frame gap over one second");
    result = { ms, frames, changed, missing, gap };
  }
  if (!result?.changed) failures.add("no motion");
  if (!result || result.ms < seconds * 1000 - 2000)
    failures.add("short playback");
  return { ...result, failures: [...failures] };
}

function measure(app, input, seconds) {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const options = { cwd, encoding: "utf8", windowsHide: true };
  const build = spawnSync("cargo", [
    "test", "--release", "--locked", "--bin", "coskin", "--no-run", "--message-format=json",
  ], { ...options, maxBuffer: 16 * 1024 * 1024 });
  if (build.status !== 0) throw new Error(build.error?.message || build.stderr || "Build failed.");
  const test = build.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    .find(item => item.target?.name === "coskin" && item.profile?.test && item.executable);
  if (!test) throw new Error("No Windows test binary.");
  const env = {
    ...process.env,
    COSKIN_WINDOW: app,
    COSKIN_MOVIE: input === "current" ? input : resolve(input),
    COSKIN_SECONDS: String(seconds),
  };
  if (env.COSKIN_AREA && (!["window","reading","margins","sidebar"].includes(env.COSKIN_AREA) ||
      (app !== "codex" && !["window","reading"].includes(env.COSKIN_AREA))))
    throw new Error("Supported COSKIN_AREA values are window, reading, or margins and sidebar for Codex.");
  delete env.COSKIN_DXVA;
  const run = spawnSync(test.executable, [
    "--exact", "live::tests::real_window", "--ignored", "--nocapture", "--test-threads=1",
  ], { ...options, env, timeout: (seconds + 30) * 1000 });
  if (run.status !== 0) throw new Error(run.error?.message || run.stderr || "Check the open window and media file.");
  return run.stdout;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app, input, duration] = process.argv.slice(2);
  const seconds = Number(duration);
  if (process.argv.length !== 5 || !input || !Number.isInteger(seconds) || seconds < 5 ||
      seconds > 86400 || !["codex","claude","orca","t3","paseo","antigravity","--log"].includes(app)) {
    console.error("node tools/soak.mjs APP MOVIE SECONDS  |  node tools/soak.mjs --log TRACE SECONDS");
    process.exitCode = 2;
  } else {
    const log = app === "--log" ? readFileSync(input, "utf8") : measure(app, input, seconds);
    const summary = summarize(log, seconds);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failures.length) process.exitCode = 1;
  }
}
