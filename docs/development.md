# Development and build

For contributors building CoSkin from source. Installation and usage are covered in the [README](../README.en.md).

## Requirements

- Windows x64.
- Node 24 and .NET 10 SDK.
- Visual Studio 2022 C++ x64 build tools for the native connection module.

## Build and check

Run these commands from the repository root.

```powershell
npm ci --ignore-scripts
npm test
npm run lint
npm run typecheck
node scripts/build.mjs --native --portable
dotnet run --project tests/CoSkin.HostTests -c Release
dotnet run --project tests/CoSkin.AssetStorageTests -c Release
dotnet run --project tests/CoSkin.PosterCacheTests -c Release
```

The portable Windows output is in `dist/windows`. Keep CoSkin.Loader.exe, renderer.js and THIRD-PARTY-NOTICES.txt together.

The default executable maps uncompressed .NET assemblies directly. This reduces private memory and startup CPU time at the cost of a larger file on disk. To produce an optional smaller executable after the build above, run the following command.

```powershell
dotnet publish src/CoSkin.Loader -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -o dist/windows-small
```

## Source layout and compact export

The protocol definitions live in `protocol/` and `profiles/`. Builds, tests and type checks regenerate five C# and JavaScript/TypeScript views under `dist/generated/`. Run `node scripts/gen-protocol.mjs` when preparing a new checkout for an editor. The four-language tables in `assets/locales/` are bundled into the renderer.

From a development checkout, run `npm run source:compact` to create an independent project under `dist/CoSkin-source/`. For another export, pass a fresh directory name with `npm run source:compact -- example`. The export preserves the source file inventory and the normal build and test commands. Its own export tooling is omitted.

The compact project uses Terser, esbuild, TypeScript and Roslyn to shorten internal names, remove comments and reduce whitespace. The exporter checks TypeScript tokens and syntax trees and C# syntax and literal values. Its size check counts UTF-8 bytes and physical lines under `src/` with LF endings. Translation data is listed separately. Keep the development checkout for editing, documentation and full JSDoc type checking. Rerun the build and tests in a clean copy of each export.

Run `node scripts/build.mjs --native-only` to rebuild just the native bridge. The ordinary build checks the embedded scripts against the same source encoder.

## Application artwork

Edit `assets/coskin.svg` and `assets/theme-preview.svg` to change the icon and setup illustration. Run `python scripts/build-icon.py` with Pillow and resvg-py installed. The script produces the Windows ICO, PNG preview, WebP panel mark and PNG for the installer. Keep the generated files together. The 16–24 px icon frames omit the tiny window controls.

## Project documentation

- [Architecture and change procedure](architecture.md)
- [Supported Codex builds and validation](support-matrix.md)
- [Custom effect development](custom-effects.md)
- [.coskin package format](coskin-package-v1.md)
- [GitHub release packaging and signing](updates.md)
