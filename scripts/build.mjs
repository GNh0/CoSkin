// The single CoSkin build entry point. Steps, in order:
//   1. Generate the host and renderer protocol from protocol/*.json
//      (same check as `node scripts/gen-protocol.mjs --check`).
//   2. Native bridge: with --native, rebuild assets/native/CoSkin.Native.dll using
//      Visual Studio x64 C++ build tools. Without it the
//      existing DLL is used; a missing DLL, or one whose embedded bridge scripts differ
//      from the sources, fails with how to rebuild it (a release must not ship a bridge
//      that lacks the commands the host and renderer now use). --allow-stale-native
//      turns the stale case into a warning for local experiments.
//   3. Bundle the renderer (scripts/bundle.mjs -> dist/renderer.js, dist/gif-worker.json,
//      dist/mcp-guest-program.js).
//   4. Build the Windows loader: Release build, or with --portable a self-contained
//      single-file publish into dist/windows.
//
//   node scripts/build.mjs [--portable] [--dotnet <dotnet.exe>] [--native|--native-only] [--allow-stale-native]
//
// scripts/build.ps1 is a thin wrapper around this script.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateProtocol, staleOutputs } from "./gen-protocol.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const USAGE =
  "Usage: node scripts/build.mjs [--portable] [--dotnet <dotnet.exe>] [--native|--native-only] [--allow-stale-native]";

function fail(message) {
  console.error("build: " + message);
  process.exit(1);
}

function parseArguments(argv) {
  const options = { portable: false, native: false, allowStaleNative: false, dotnet: "dotnet" };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--portable") options.portable = true;
    else if (argument === "--native" || argument === "--native-only") options.native = argument;
    else if (argument === "--allow-stale-native") options.allowStaleNative = true;
    else if (argument === "--dotnet") {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        fail("--dotnet 뒤에 SDK 실행 경로가 필요합니다.\n" + USAGE);
      options.dotnet = value;
    } else if (argument === "--help" || argument === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else fail("알 수 없는 옵션: " + argument + "\n" + USAGE);
  }
  return options;
}

function run(label, command, args) {
  console.log(`\n[build] ${label}`);
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", shell: false });
  if (result.error) fail(`${label} 실행 실패: ${result.error.message}`);
  if (result.status !== 0) {
    console.error(`build: ${label} 실패 (exit ${result.status ?? "signal " + result.signal})`);
    process.exit(result.status ?? 1);
  }
}

function checkProtocol() {
  console.log("[build] 프로토콜 생성 및 확인");
  generateProtocol(root);
  if (staleOutputs(root).length) fail("프로토콜 생성 파일이 일치하지 않습니다.");
}

const NATIVE_DLL = "assets/native/CoSkin.Native.dll";
const NATIVE_HEADER = "assets/native/SessionSource.h";
const NATIVE_SCRIPTS = [
  ["CoSkinPipeSessionSource", "src/CoSkin.Loader/native-pipe-session.js"],
  ["CoSkinRendererBridgeSource", "src/CoSkin.Loader/native-renderer-bridge.js"],
];
const REBUILD_HINT =
  "Visual Studio x64 C++ 빌드 도구가 있는 PC에서 `node scripts/build.mjs --native`" +
  " (또는 `powershell -NoProfile -File scripts/build-native.ps1`)로 다시 만드세요.";

// The compiler and the freshness check share one source encoder. The DLL embeds the bridge
// scripts as raw-string pieces of at most 7000 UTF-16 units, never ending on a high surrogate.
function nativeSourceArray(name, text) {
  if (text.includes(')CoSkinJS"')) fail("Native bridge raw string delimiter collision.");
  const pieces = [];
  for (let offset = 0; offset < text.length; ) {
    let length = Math.min(7000, text.length - offset);
    const last = text.charCodeAt(offset + length - 1);
    if (last >= 0xd800 && last <= 0xdbff) length--;
    pieces.push(`R"CoSkinJS(${text.slice(offset, offset + length)})CoSkinJS"`);
    offset += length;
  }
  return `static const char* const ${name}[]={\n${pieces.join(",\n")}\n};\n`;
}

function buildNative(header) {
  const cwd = join(root, "assets/native/build");
  const finder = join(process.env["ProgramFiles(x86)"] || "", "Microsoft Visual Studio/Installer/vswhere.exe");
  const result = spawnSync(finder, ["-latest", "-products", "*", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath", "-utf8"], { encoding: "utf8" });
  const studio = result.stdout?.trim();
  if (result.status !== 0 || !studio) fail("Visual Studio x64 C++ 빌드 도구가 필요합니다.");
  console.log("\n[build] 네이티브 브리지 빌드");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "SessionSource.h"), header);
  // vcvars64 sets up the compiler in its own child process. Keep paths relative
  // to the output directory so shell metacharacters in the checkout are inert.
  const compile = 'call "%COSKIN_VCVARS%" && cl /nologo /std:c++17 /LD /MT /EHsc /W4 /WX /O2 /guard:cf /I. ' +
    '..\\..\\..\\src\\CoSkin.Native\\Bridge.cpp /Fo:CoSkin.Native.obj /link /OUT:CoSkin.Native.dll /DYNAMICBASE /NXCOMPAT /guard:cf user32.lib';
  const built = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", '"' + compile + '"'], {
    cwd, stdio: "inherit", windowsVerbatimArguments: true,
    env: { ...process.env, Path: dirname(finder) + ";" + process.env.Path, COSKIN_VCVARS: join(studio, "VC/Auxiliary/Build/vcvars64.bat") },
  });
  if (built.status !== 0) fail(built.error?.message || "CoSkin.Native 빌드 실패");
  renameSync(join(cwd, "CoSkin.Native.dll"), join(root, NATIVE_DLL));
  renameSync(join(cwd, "SessionSource.h"), join(root, NATIVE_HEADER));
}

function checkNative(options) {
  // Line endings are ignored: the repository checks out LF and they do not change the scripts.
  const read = (path) =>
    readFileSync(join(root, path), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const expected = NATIVE_SCRIPTS.map(([name, path]) => nativeSourceArray(name, read(path))).join("");
  if (options.native) return buildNative(expected);
  if (!existsSync(join(root, NATIVE_DLL)))
    fail(`${NATIVE_DLL}이 없습니다. Release 빌드에 필요합니다.\n${REBUILD_HINT}`);
  const header = existsSync(join(root, NATIVE_HEADER)) ? read(NATIVE_HEADER) : null;
  const dllTime = statSync(join(root, NATIVE_DLL)).mtimeMs;
  const bridgeNewer = statSync(join(root, "src/CoSkin.Native/Bridge.cpp")).mtimeMs > dllTime;
  if (header === expected && !bridgeNewer) return;
  const reason =
    `${NATIVE_DLL}이 현재 소스보다 오래되었습니다` +
    ` (${header !== expected ? "내장된 브리지 스크립트가 다름" : "Bridge.cpp가 더 최신"}).`;
  if (!options.allowStaleNative)
    fail(`${reason}\n${REBUILD_HINT}\n실험용으로 기존 DLL을 쓰려면 --allow-stale-native를 붙이세요.`);
  console.warn(`\n[build] 경고: ${reason}\n--allow-stale-native: 기존 DLL로 계속 빌드합니다.\n`);
}

const options = parseArguments(process.argv.slice(2));
checkProtocol();
checkNative(options);
if (options.native === "--native-only") process.exit(0);
run("렌더러 번들 (scripts/bundle.mjs)", process.execPath, ["scripts/bundle.mjs"]);
run(
  options.portable ? "Windows 로더 배포 (dist/windows)" : "Windows 로더 Release 빌드",
  options.dotnet,
  options.portable
    ? [
        "publish",
        "src/CoSkin.Loader/CoSkin.Loader.csproj",
        "-c",
        "Release",
        "-r",
        "win-x64",
        "--self-contained",
        "true",
        "-p:PublishSingleFile=true",
        "-o",
        "dist/windows",
      ]
    : ["build", "src/CoSkin.Loader/CoSkin.Loader.csproj", "-c", "Release"],
);
console.log(options.portable ? "\n[build] 완료: dist/windows/CoSkin.Loader.exe" : "\n[build] 완료");
