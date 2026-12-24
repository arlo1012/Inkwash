#!/usr/bin/env node
/**
 * Sync `SHARED_CORE_DISCIPLINE` from `@inkwash/core` into `skills/inkwash/SKILL.md`.
 * Usage:
 *   node scripts/sync-skill.mjs          # update SKILL.md in place
 *   node scripts/sync-skill.mjs --check  # exit 1 if SKILL.md is out of sync
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distPath = path.join(rootDir, 'packages/core/dist/agent/shared-discipline.js');
const skillPath = path.join(rootDir, 'skills/inkwash/SKILL.md');

const BEGIN = '<!-- BEGIN:SHARED_CORE_DISCIPLINE -->';
const END = '<!-- END:SHARED_CORE_DISCIPLINE -->';

if (!fs.existsSync(distPath)) {
  console.error(`[sync-skill] Missing ${distPath}. Run "pnpm --filter @inkwash/core build" first.`);
  process.exit(1);
}

const { SHARED_CORE_DISCIPLINE } = await import(pathToFileURL(distPath).href);
if (typeof SHARED_CORE_DISCIPLINE !== 'string' || !SHARED_CORE_DISCIPLINE.trim()) {
  console.error('[sync-skill] SHARED_CORE_DISCIPLINE export not found or empty.');
  process.exit(1);
}

const raw = fs.readFileSync(skillPath, 'utf8');
const startIdx = raw.indexOf(BEGIN);
const endIdx = raw.indexOf(END);
if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
  console.error(`[sync-skill] Sync markers not found in ${skillPath}.`);
  process.exit(1);
}

const next =
  raw.slice(0, startIdx + BEGIN.length) +
  '\n' +
  SHARED_CORE_DISCIPLINE.trim() +
  '\n' +
  raw.slice(endIdx);

const checkOnly = process.argv.includes('--check');
if (checkOnly) {
  if (raw !== next) {
    console.error('[sync-skill] skills/inkwash/SKILL.md is out of sync with SHARED_CORE_DISCIPLINE. Run "pnpm sync:skill".');
    process.exit(1);
  }
  console.log('[sync-skill] OK: SKILL.md is in sync.');
  process.exit(0);
}

if (raw !== next) {
  fs.writeFileSync(skillPath, next, 'utf8');
  console.log('[sync-skill] Updated skills/inkwash/SKILL.md from SHARED_CORE_DISCIPLINE.');
} else {
  console.log('[sync-skill] Already up to date.');
}
