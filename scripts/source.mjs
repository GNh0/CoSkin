import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { minify } from "terser";
import { transform } from "esbuild";
import ts from "typescript";
import { generateProtocol } from "./gen-protocol.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const destination = process.argv[2] || "CoSkin-source";
if (!/^[A-Za-z0-9][\w.-]*$/.test(destination))
  throw Error("Use a single export directory name");
const out = path.join("dist", destination);
generateProtocol();
if (fs.existsSync(out))
  throw Error(
    out +
      " already exists. Supply a new name with npm run source:compact -- <name>.",
  );
fs.mkdirSync(out);
const ignore = new Set([
  "bin",
  "obj",
  "node_modules",
  "native",
  "__pycache__",
  "CoSkin.Source",
  "source.mjs",
  "review",
  "integration",
]);
function* files(base) {
  for (const item of fs.readdirSync(base, { withFileTypes: true })) {
    if (
      ignore.has(item.name) ||
      item.name.startsWith(".") ||
      item.isSymbolicLink()
    )
      continue;
    const file = path.join(base, item.name);
    if (item.isDirectory()) yield* files(file);
    else if (item.isFile()) yield file;
  }
}
const inventory = new Set([
  ...fs
    .readdirSync(".")
    .filter((n) =>
      /^(README(\.[\w-]+)?\.md|THIRD-PARTY-NOTICES.txt|Directory.Build.targets|tsconfig(\.renderer)?\.json|eslint.config.mjs|package(-lock)?\.json|\.gitignore|\.editorconfig|\.gitattributes)$/.test(
        n,
      ),
    ),
]);
for (const base of [
  ".github",
  "assets",
  "scripts",
  "protocol",
  "profiles",
  "compatibility",
  "tests",
  "docs",
  "src",
])
  for (const file of files(base)) inventory.add(file);
// In the checkout, never collect ignored local screenshots, binaries or secrets.
if (fs.existsSync(".git")) {
  const known = new Set(
    execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
      encoding: "utf8",
    })
      .split("\0")
      .map((file) => path.normalize(file)),
  );
  for (const file of inventory) if (!known.has(file)) inventory.delete(file);
}
for (const file of inventory) {
  if (file.startsWith("src" + path.sep)) continue;
  const dest = path.join(out, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
}
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
delete pkg.scripts["source:compact"];
fs.writeFileSync(
  path.join(out, "package.json"),
  JSON.stringify(pkg, null, 2) + "\n",
);
// Type declarations and TS modules remain TypeScript. Require the same parse
// tree and token text after whitespace changes, including line-sensitive syntax.
function compactTypes(source, name) {
  const parse = (s) =>
    ts.createSourceFile(name, s, ts.ScriptTarget.Latest, true);
  const tokens = (root) => {
    const list = [];
    function walk(n) {
      const kids = n.getChildren(root);
      if (kids.length) kids.forEach(walk);
      else if (
        n.kind < ts.SyntaxKind.FirstNode &&
        n.kind !== ts.SyntaxKind.EndOfFileToken
      )
        list.push(n);
    }
    walk(root);
    return list;
  };
  function structure(root) {
    const shape = [];
    const visit = (n) => {
      shape.push(n.kind);
      ts.forEachChild(n, visit);
      shape.push(-1);
    };
    visit(root);
    return shape;
  }
  const original = parse(source);
  const all = tokens(original);
  let prev = "",
    line = 0,
    code = "";
  for (const node of all) {
    const s = node.getText(original);
    const wrap =
      (ts.isSourceFile(node.parent?.parent) &&
        node.parent.getStart() === node.getStart()) ||
      (line > 70 && /[;,{]$/.test(prev));
    if (code && wrap && !/^(?:else|catch|finally|[;,)])/u.test(s)) {
      code += "\n";
      line = 0;
    } else if (
      (/[\w$]$/.test(prev) && /^[\w$]/.test(s)) ||
      (/[-+]$/.test(prev) && /^[-+]/.test(s)) ||
      (prev.endsWith(">") && s.startsWith("="))
    ) {
      code += " ";
      line++;
    }
    prev = s;
    code += s;
    line += s.length;
  }
  const reparse = parse(code);
  if (
    reparse.parseDiagnostics.length ||
    !isDeepStrictEqual(structure(original), structure(reparse)) ||
    !isDeepStrictEqual(
      tokens(reparse).map((t) => [t.kind, t.getText()]),
      all.map((t) => [t.kind, t.getText()]),
    )
  )
    return source;
  return code + "\n";
}

// The two native files are expressions evaluated by the host. A temporary
// declaration preserves their result, including the renderer IIFE's return value.
async function compactJavaScript(source, file, native) {
  const src = native
    ? "const session=(" + source.trim().replace(/;$/u, "") + ");"
    : source;
  const reserved = [
    "t",
    "Panel",
    "Controller",
    "BackgroundView",
    ...(source.match(/\b_\w+\b/g) || []),
  ];
  const result = await minify(src, {
    ecma: 2022,
    module: !native,
    mangle: { reserved, keep_classnames: true },
    compress: {
      passes: 2,
      pure_getters: false,
      keep_classnames: true,
      drop_debugger: false,
      side_effects: !native,
    },
    format: { quote_style: 2, max_line_len: 135, comments: false },
  });
  let code = result.code;
  if (native) {
    if (!code.startsWith("const session="))
      throw Error("Invalid native expression " + file);
    return code.slice("const session=".length).replace(/;$/u, "") + "\n";
  }
  // Keep classes inspectable by source-level consumers of the host protocol.
  const tree = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const offsets = tree.statements
    .filter(ts.isClassDeclaration)
    .flatMap((cl) => cl.members.map((m) => m.getStart()))
    .sort((a, b) => b - a);
  for (const i of offsets)
    code = code.slice(0, i).trimEnd() + "\n  " + code.slice(i);
  return (
    code.replace(/contractVersion:\s*(\d+),/g, "contractVersion: $1,") + "\n"
  );
}
for (const file of inventory) {
  if (!file.startsWith("src" + path.sep) || file.endsWith(".cs")) continue;
  const src = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  let code = src;
  if (file.endsWith(".js"))
    code = await compactJavaScript(
      src,
      file,
      path.basename(path.dirname(file)) === "CoSkin.Loader",
    );
  else if (file.endsWith(".ts")) code = compactTypes(src, file);
  else if (file.endsWith(".css"))
    code = (
      await transform(src, {
        loader: "css",
        target: "chrome140",
        charset: "utf8",
        minify: true,
      })
    ).code.replaceAll("}", "}\n");
  const dest = path.join(out, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, code);
}
execFileSync(
  "dotnet",
  [
    "run",
    "--project",
    "scripts/CoSkin.Source",
    "-c",
    "Release",
    "--",
    path.resolve(out),
  ],
  { stdio: "inherit" },
);
const sourceFiles = [...inventory].filter((f) =>
  f.startsWith("src" + path.sep),
);
const exported = [...files(path.join(out, "src"))].map((f) =>
  path.relative(out, f),
);
if (!isDeepStrictEqual(sourceFiles.sort(), exported.sort()))
  throw Error("Source inventory mismatch");
function totals(names) {
  const sizes = { files: 0, bytes: 0, lines: 0 };
  for (const file of names) {
    const data = fs.readFileSync(path.join(out, file));
    sizes.files++;
    sizes.bytes += data.length;
    sizes.lines +=
      data.toString("utf8").split(/\r?\n/).length -
      (data.at(-1) === 10 ? 1 : 0);
  }
  return sizes;
}
const size = totals(sourceFiles);
const locales = totals(
  [...files(path.join(out, "assets/locales"))].map((file) =>
    path.relative(out, file),
  ),
);
console.log(out, { src: size, locales });
if (size.bytes > 881759 || size.lines > 21376)
  throw Error("Source exceeds half of the 9f2d7eb baseline.");
