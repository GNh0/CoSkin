import { transform } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Windows sandbox paths need explicit workspace resolution in production and tests.
export function workspaceBundle({ minify = false } = {}) {
  const workspace = process.cwd();
  return {
    name: 'workspace-bundle',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const directory = args.importer
          ? path.dirname(path.resolve(workspace, args.importer))
          : workspace;
        let resolved = args.path.startsWith('.') || args.path.startsWith('src/')
          ? path.resolve(directory, args.path)
          : require.resolve(args.path, { paths: [directory] });
        if (!fs.existsSync(resolved)) {
          if (fs.existsSync(resolved + '.js')) resolved += '.js';
          else if (fs.existsSync(path.join(resolved, 'index.js')))
            resolved = path.join(resolved, 'index.js');
        }
        if (fs.statSync(resolved).isDirectory()) resolved = require.resolve(resolved);
        if (!resolved.startsWith(workspace + path.sep))
          throw Error('Module outside workspace');
        return { path: path.relative(workspace, resolved).split(path.sep).join('/'), namespace: 'workspace' };
      });
      build.onLoad({ filter: /.*/, namespace: 'workspace' }, async ({ path: file }) => {
        const absolute = path.resolve(workspace, file);
        const ext = path.extname(file).slice(1);
        if (ext === 'webp') return { contents: fs.readFileSync(absolute), loader: 'dataurl' };
        let contents = fs.readFileSync(absolute, 'utf8');
        if (ext !== 'css') return { contents, loader: ['ts', 'json'].includes(ext) ? ext : 'js' };

        if (minify) contents = (await transform(contents, { loader: 'css', minify, target: 'chrome140', charset: 'utf8' })).code;
        return { contents, loader: 'text' };
      });
    },
  };
}
