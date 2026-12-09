#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(__dirname, '..');
const repoRoot = resolve(cliRoot, '../..');
const entry = resolve(cliRoot, 'src/index.ts');
const outfile = resolve(repoRoot, 'skills/inkwash/scripts/inkwash_cli.mjs');

const require = createRequire(import.meta.url);
let esbuild;
const candidateResolvers = [
  () => require('esbuild'),
  () => require(resolve(repoRoot, 'node_modules/.pnpm/node_modules/esbuild/lib/main.js')),
];
for (const loader of candidateResolvers) {
  try {
    esbuild = loader();
    if (esbuild) break;
  } catch {
    // try next
  }
}
if (!esbuild) {
  throw new Error('esbuild not found in workspace node_modules');
}

mkdirSync(dirname(outfile), { recursive: true });

await esbuild.build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  minify: true,
  treeShaking: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'none',
  banner: {
    js: '#!/usr/bin/env node\n// Generated from @inkwash/cli + @inkwash/core/engine (single source of truth). Run `pnpm --filter @inkwash/cli build` to rebuild.',
  },
  alias: {
    '@inkwash/core': resolve(repoRoot, 'packages/core/src/engine.ts'),
  },
});

if (existsSync(outfile)) {
  chmodSync(outfile, 0o755);
}

process.stdout.write(`Bundled standalone CLI -> ${outfile}\n`);
