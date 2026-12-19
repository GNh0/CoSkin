import { build } from "esbuild";
import fs from "node:fs";
import { workspaceBundle } from "./workspace-bundle.mjs";
import { generateProtocol } from "./gen-protocol.mjs";

generateProtocol();
const common = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome140",
  // Sent to every Codex window on each attach and reload; the external source
  // map keeps diagnostics readable.
  minify: true,
  keepNames: true,
  legalComments: "none",
  charset: "utf8",
  plugins: [workspaceBundle({ minify: true })],
};
const worker = await build({
  ...common,
  entryPoints: ["src/renderer/gif-worker.js"],
  write: false,
});
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync(
  "dist/gif-worker.json",
  JSON.stringify(worker.outputFiles[0].text),
);
// The MCP guest program runs in another document, so it is built on its own
// without keepNames: the renderer bundle's name helper does not exist there.
const guestProgram = await build({
  ...common,
  entryPoints: ["src/renderer/mcp-guest-program.js"],
  globalName: "__coskinMcpGuestProgram",
  keepNames: false,
  write: false,
});
fs.writeFileSync(
  "dist/mcp-guest-program.js",
  `export default ${JSON.stringify(guestProgram.outputFiles[0].text)};\n`,
);
await build({
  ...common,
  entryPoints: ["src/renderer/entry.js"],
  outfile: "dist/renderer.js",
  sourcemap: "external",
});
