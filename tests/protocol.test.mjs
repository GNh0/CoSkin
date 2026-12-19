import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, staleOutputs } from "../scripts/gen-protocol.mjs";
import { LIMITS, RENDERER_METHODS, REQUEST_OPERATIONS } from "../dist/generated/protocol.g.js";
import { MEDIA_LIMITS } from "../src/core/media-limits.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const model = loadProtocol(root);
const rendererSources = readdirSync(join(root, "src/renderer"))
  .filter((name) => name.endsWith(".js"))
  .map((name) => read("src/renderer/" + name));

test("generated protocol files match protocol/*.json", () => {
  assert.deepEqual(staleOutputs(root), [], "run node scripts/gen-protocol.mjs");
});

test("every renderer method in the protocol exists on the Controller", () => {
  const controller = read("src/renderer/controller.js");
  const body = controller.slice(controller.indexOf("export class Controller"));
  const member = (source, name) =>
    new RegExp(`^\\s{2}(?:async\\s+)?(?:get\\s+)?${name}\\s*\\(`, "m").test(source) ||
    new RegExp(`this\\.${name}\\s*=`).test(source);
  for (const method of model.methods) {
    const [head, ...rest] = method.name.split(".");
    assert.ok(member(body, head), `Controller.${head} is missing for protocol method ${method.name}`);
    if (!rest.length) continue;
    // A dotted name calls a method on an object the controller constructs.
    const created = new RegExp(`this\\.${head}\\s*=\\s*new\\s+(\\w+)\\(`).exec(body);
    assert.ok(created, `Controller.${head} is not constructed from a class`);
    const owner = rendererSources.find((source) => new RegExp(`class\\s+${created[1]}\\b`).test(source));
    assert.ok(owner, `class ${created[1]} not found`);
    const classBody = owner.slice(owner.search(new RegExp(`class\\s+${created[1]}\\b`)));
    assert.ok(member(classBody, rest.join(".")), `${created[1]}.${rest.join(".")} is missing`);
  }
  for (const field of model.protocol.controllerFields.fields)
    assert.match(body, new RegExp(`this\\.${field}\\s*=`), `Controller.${field} is never assigned`);
  assert.equal(RENDERER_METHODS.length, model.methods.length);
});

test("page functions and host globals are wired in the renderer bundle", () => {
  const entry = read("src/renderer/entry.js");
  for (const fn of model.functions)
    assert.match(entry, new RegExp(`window\\.${fn.global}\\s*=`), `entry.js does not install ${fn.global}`);
  const queries = Object.values(model.queries).join("\n");
  for (const value of model.globals)
    assert.ok(
      rendererSources.some((source) => source.includes(value.global)) || queries.includes(value.global),
      `${value.global} is neither read by the renderer nor by a protocol query`,
    );
});

test("protocol queries are single JavaScript expressions", () => {
  for (const [name, expression] of Object.entries(model.queries))
    assert.doesNotThrow(() => new Function(`return (${expression});`), `query ${name}`);
});

test("request operations match the host handlers and the renderer", () => {
  const host = read("src/CoSkin.Loader/Library.cs") + read("src/CoSkin.Loader/Program.Requests.cs");
  for (const op of Object.keys(REQUEST_OPERATIONS))
    assert.ok(host.includes(`"${op}"`), `host does not handle request ${op}`);
  const library = read("src/CoSkin.Loader/Library.cs");
  for (const [, op] of library.matchAll(/case "([a-z-]+)":/g))
    assert.ok(op in REQUEST_OPERATIONS, `Library handles ${op} but protocol/protocol.json does not list it`);
  for (const source of rendererSources)
    for (const [, op] of source.matchAll(/request\("([a-z-]+)"/g))
      assert.ok(op in REQUEST_OPERATIONS, `renderer sends ${op} but protocol/protocol.json does not list it`);
  assert.match(
    read("src/renderer/controller.js"),
    new RegExp(`contractVersion: ${model.requests.contractVersion},`),
    "renderer request contract version differs from the protocol",
  );
});

test("JavaScript media limits come from protocol/limits.json", () => {
  assert.deepEqual(MEDIA_LIMITS, {
    bytes: LIMITS.imageBytes,
    videoBytes: LIMITS.videoBytes,
    transferBytes: LIMITS.transferBytes,
    dimension: LIMITS.dimension,
    pixels: LIMITS.pixels,
    frames: LIMITS.frames,
    totalFramePixels: LIMITS.totalFramePixels,
    minDelayMs: LIMITS.minDelayMs,
    maxDurationMs: LIMITS.maxDurationMs,
    maxLoops: LIMITS.maxLoops,
  });
  for (const [name, limit] of Object.entries(model.limits)) assert.equal(LIMITS[name], limit.value, name);
});

test("the standalone Python packager uses the protocol limits", () => {
  const python = read("scripts/package-theme.py");
  const constant = (name) => {
    const match = new RegExp(`^${name} = ([0-9 *]+)$`, "m").exec(python);
    assert.ok(match, `${name} not found in scripts/package-theme.py`);
    return match[1].split("*").reduce((product, factor) => product * Number(factor.trim()), 1);
  };
  assert.equal(constant("MAX_PACKAGE"), LIMITS.packageBytes);
  assert.equal(constant("MAX_EXPANDED"), LIMITS.expandedBytes);
  assert.equal(constant("MAX_JSON"), LIMITS.packageJsonBytes);
  assert.equal(constant("MAX_MEDIA"), LIMITS.imageBytes);
  assert.equal(constant("MAX_VIDEO"), LIMITS.videoBytes);
  assert.equal(constant("MAX_FILES"), LIMITS.packageFiles);
});

test("the C# host reads limits from the generated file", () => {
  const generated = read("dist/generated/Protocol.g.cs");
  for (const [name, limit] of Object.entries(model.limits)) {
    const constant = name[0].toUpperCase() + name.slice(1);
    assert.match(generated, new RegExp(`internal const long ${constant} = ${limit.value};`));
  }
  assert.match(read("src/CoSkin.Loader/MediaLimits.cs"), /ImageBytes = ProtocolLimits\.ImageBytes/);
  assert.match(read("src/CoSkin.Loader/Package.cs"), /MaxPackage = ProtocolLimits\.PackageBytes/);
});
