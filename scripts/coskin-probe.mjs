#!/usr/bin/env node
// coskin probe: ask the running resident CoSkin (read-only "health" request
// over its named pipe) for each Codex window's DOM probe, then write
//   (a) a fixture  profiles/fixtures/<appId>/<version>/dom.json  (renderers
//       with the structural fingerprint only; text is never stored), and
//   (b) a report   <out>/probe-report-<rendererId>.json  plus a console
//       summary: which profile targets resolve or miss, by which strategy,
//       and draft hotfix locators for misses.
// Older renderers without a fingerprint get a report from their own adapter
// counts and the marker names their probe mentions.
//
// Usage: node scripts/coskin-probe.mjs [--identity DOMAIN\user] [--store PATH]
//          [--out DIR] [--no-fixture] [--force] [--input health.json]
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_ID,
  buildReport,
  decodeFrame,
  encodeFrame,
  fixtureFromFingerprint,
  fixturePath,
  formatReport,
  healthRequest,
  legacyReport,
  pipeName,
  windowsFromHealth,
} from "./probe/report.mjs";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = { fixture: true, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw Error(arg + " needs a value");
      return argv[++i];
    };
    if (arg === "--identity") options.identity = value();
    else if (arg === "--store") options.store = value();
    else if (arg === "--out") options.out = value();
    else if (arg === "--input") options.input = value();
    else if (arg === "--no-fixture") options.fixture = false;
    else if (arg === "--force") options.force = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw Error("unknown argument " + arg);
  }
  return options;
}

function request(pipe, message, { attempts = 20, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const connect = () => {
      const socket = net.connect(pipe);
      let buffer = Buffer.alloc(0),
        connected = false;
      const timer = setTimeout(() => {
        socket.destroy();
        reject(Error("no reply within " + timeoutMs + " ms"));
      }, timeoutMs);
      socket.on("connect", () => {
        connected = true;
        socket.write(encodeFrame(message));
      });
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        try {
          const frame = decodeFrame(buffer);
          if (!frame) return;
          clearTimeout(timer);
          socket.end();
          resolve(frame.value);
        } catch (error) {
          clearTimeout(timer);
          socket.destroy();
          reject(error);
        }
      });
      socket.on("error", (error) => {
        clearTimeout(timer);
        if (!connected && ++attempt < attempts) setTimeout(connect, 300);
        else reject(error);
      });
    };
    connect();
  });
}

/** Locator report and policy from the compatibility file a current host wrote. */
function readCompatibility(window) {
  if (window.locator || !window.compatibilityPath) return;
  try {
    const report = JSON.parse(fs.readFileSync(window.compatibilityPath, "utf8"));
    window.locator = report?.locator ?? null;
    window.policy = report?.policy ?? null;
    window.appVersion ??= report?.policy?.appVersion ?? null;
  } catch {
    // The summary in the health reply is enough for the report.
  }
}
function readProbe(window) {
  if (window.probe) return window.probe;
  if (!window.probePath) return null;
  try {
    return JSON.parse(fs.readFileSync(window.probePath, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 14).join("\n"));
    return;
  }
  let health;
  if (options.input) health = JSON.parse(fs.readFileSync(options.input, "utf8"));
  else {
    if (process.platform !== "win32") throw Error("the resident pipe exists on Windows only");
    const identity = options.identity || `${process.env.USERDOMAIN || os.hostname()}\\${process.env.USERNAME || os.userInfo().username}`;
    const store = options.store || process.env.COSKIN_STORE || path.join(process.env.LOCALAPPDATA || "", "CoSkin");
    health = await request(pipeName(identity, store), healthRequest());
  }
  if (health?.ok === false || health?.error) throw Error("resident refused: " + (health.error?.code || health.error || "error"));
  const out = path.resolve(options.out || path.join(workspace, "dist", "probe"));
  fs.mkdirSync(out, { recursive: true });
  console.log(`resident ${health?.version ?? "?"} (pid ${health?.pid ?? "?"})`);
  const windows = windowsFromHealth(health);
  if (!windows.length) console.log("no Codex windows attached");
  for (const window of windows) {
    readCompatibility(window);
    const probe = readProbe(window);
    const appVersion = window.appVersion || "unknown";
    let report;
    if (probe?.fingerprint?.body) {
      const fixture = fixtureFromFingerprint(probe.fingerprint, { appVersion, capturedAt: new Date().toISOString() });
      if (options.fixture) {
        const file = fixturePath(workspace, APP_ID, appVersion);
        if (fs.existsSync(file) && !options.force) console.log(`fixture exists, kept: ${file} (--force to replace)`);
        else {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify(fixture) + "\n");
          console.log(`fixture: ${file}`);
        }
      }
      report = buildReport(fixture, { appVersion });
    } else {
      if (!probe) console.log(`window ${window.rendererId}: no DOM probe (${window.probeError || "unavailable"})`);
      report = legacyReport(probe, { appVersion });
    }
    if (window.locator) report.rendererLocator = window.locator;
    const file = path.join(out, `probe-report-${String(window.rendererId).replace(/[^\w.-]/g, "_")}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 1) + "\n");
    console.log(`\nwindow ${window.rendererId}\n${formatReport(report)}\nreport: ${file}`);
  }
}

main().catch((error) => {
  console.error("coskin probe: " + error.message);
  process.exitCode = 1;
});
