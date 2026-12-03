#!/usr/bin/env node
/* global process, console, fetch, AbortSignal, URL, Buffer, TextDecoder */
/**
 * Fetches open-source Chinese sensitive word lexicons from GitHub (`konsheng/Sensitive-lexicon`)
 * pinned to an immutable commit SHA with cryptographic blob digest verification, and imports
 * deduplicated, normalized entries into PostgreSQL (`inkwash`, `inkwash_dev`, or both).
 *
 * Usage:
 *   node --use-env-proxy scripts/import-sensitive-words.mjs --target both
 *   node --use-env-proxy scripts/import-sensitive-words.mjs --target dev --include-broad
 *   node --use-env-proxy scripts/import-sensitive-words.mjs --db-url postgresql://...
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const gatewayPkg = path.join(ROOT, 'apps', 'gateway', 'package.json');
const require = createRequire(gatewayPkg);
const { Pool } = require('pg');

const PINNED_COMMIT_SHA = '68a595fb24d31bd9f882c081b4252443a69ac57b';
const MAX_LEXICON_FILE_BYTES = 2 * 1024 * 1024;
const VALID_TARGETS = new Set(['prod', 'dev', 'both']);

const PINNED_GIT_BLOB_SHA1 = Object.freeze({
  '暴恐词库.txt': 'adb13b1c4e314bea6603a6a59854b756691e47ba',
  '涉枪涉爆.txt': 'bd7affc3213a3fec3e21835297db12d283af2ebd',
  '反动词库.txt': '2e5e59a62b1e797a44e171e88623d71f7794a68a',
  '政治类型.txt': '04f9c44077ecc86f217778a2399afd7f81d56d1f',
  '贪腐词库.txt': 'c21cfdf3a74ecb761cb67a22477f4158fa97757d',
  '色情词库.txt': 'ec11d343a902b9be43059c37e38c19f4ba0c1c5d',
  '色情类型.txt': 'd6c8a31904371799d1a75dc9d0342e2da4e4626d',
  '广告类型.txt': '0777f8c4437ea4aa343ff4a7cef2424264574bda',
  '民生词库.txt': '12a0a5fb0da892d41325443f624feee9c89e5708',
  '补充词库.txt': '25597ae2a38f2946472da191b0754a24fa502c26',
  '其他词库.txt': '3f14910d8f98eef55beb5eedc7e9bbc89fdd565c',
  '网易前端过滤敏感词库.txt': '3375f1e8214b5b621c166aa50c2da8177028f228',
  'GFW补充词库.txt': '901d77198aaaadc729e665c10a38321fec8e6592',
});

// Higher-priority categories come first so duplicates retain their strictest classification.
const CATEGORY_FILES = [
  { category: 'violence', severity: 'block', files: ['暴恐词库.txt', '涉枪涉爆.txt'] },
  {
    category: 'politics',
    severity: 'block',
    files: ['反动词库.txt', '政治类型.txt', '贪腐词库.txt'],
  },
  { category: 'porn', severity: 'block', files: ['色情词库.txt', '色情类型.txt'] },
  { category: 'ads', severity: 'warn', files: ['广告类型.txt'] },
];

// Broad forum/comment-section lexicons contain everyday Chinese words (e.g. 时间, 人民币, 垃圾)
// and are excluded by default unless --include-broad is passed explicitly.
const BROAD_GENERAL_GROUP = {
  category: 'general',
  severity: 'block',
  files: [
    '民生词库.txt',
    '补充词库.txt',
    '其他词库.txt',
    '网易前端过滤敏感词库.txt',
    'GFW补充词库.txt',
  ],
};

// Known normal fiction/historical/medical 3-char terms present in core lists.
const NOVEL_SAFE_EXCLUSIONS = new Set([
  '解放军',
  '国民党',
  '钓鱼岛',
  '伊斯兰',
  '穆斯林',
  '阿拉伯',
  '公开信',
  '讨说法',
  '八九年',
  '咖啡因',
  '兴奋剂',
  '推背图',
  '阿芙蓉',
  '地西泮',
  '电击枪',
  '电警棒',
  '代血浆',
  '买别墅',
  '玩女人',
  '受贿罪',
  '贪财物',
  '自动辞',
  '撤职。',
]);

function computeGitBlobSha1(buf) {
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

function normalizeWord(raw) {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

function isPureNoise(norm) {
  // Reject purely numeric / ASCII punctuation / whitespace strings to avoid false positives.
  return /^[\d\s\p{P}\p{S}]+$/u.test(norm);
}

function readEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return new Map();
  const map = new Map();
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map.set(trimmed.slice(0, eq).trim(), v);
  }
  return map;
}

function toHostPostgresUrl(rawUrl, dbNameOverride) {
  const url = new URL(rawUrl);
  const hostPortOverride = process.env.INKWASH_HOST_PG_ADDR?.trim();
  if (hostPortOverride) {
    url.host = hostPortOverride;
  }
  if (dbNameOverride) url.pathname = `/${dbNameOverride}`;
  return url.toString();
}

function parseCliArgs(argv) {
  let target = 'both';
  let explicitUrl = '';
  let ref = PINNED_COMMIT_SHA;
  let includeBroad = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      if (!argv[i + 1]) throw new Error('Missing value for --target (expected prod, dev, or both)');
      target = argv[++i];
    } else if (arg === '--db-url') {
      if (!argv[i + 1]) throw new Error('Missing value for --db-url');
      explicitUrl = argv[++i];
    } else if (arg === '--ref') {
      if (!argv[i + 1]) throw new Error('Missing value for --ref (expected 40-char commit SHA)');
      ref = argv[++i];
    } else if (arg === '--include-broad') {
      includeBroad = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (!explicitUrl && !VALID_TARGETS.has(target)) {
    throw new Error(`Invalid --target "${target}" (expected prod, dev, or both)`);
  }
  if (!/^[0-9a-f]{40}$/i.test(ref)) {
    throw new Error(`--ref must be an immutable 40-char commit SHA, got "${ref}"`);
  }
  return { target, explicitUrl, ref: ref.toLowerCase(), includeBroad };
}

async function readBoundedBuffer(res, maxBytes, label) {
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Lexicon file ${label} exceeded safety size limit (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

async function fetchLexiconEntries(ref, options = {}) {
  const { includeBroad = false } = options;
  const groups = includeBroad ? [...CATEGORY_FILES, BROAD_GENERAL_GROUP] : CATEGORY_FILES;
  const lexiconBase = `https://raw.githubusercontent.com/konsheng/Sensitive-lexicon/${ref}/Vocabulary`;
  const deduped = new Map();
  const perCategoryFetched = {};

  for (const group of groups) {
    perCategoryFetched[group.category] = 0;
    for (const fileName of group.files) {
      const url = `${lexiconBase}/${encodeURIComponent(fileName)}`;
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!res.ok) {
        throw new Error(`Failed to fetch lexicon file ${fileName}: HTTP ${res.status}`);
      }
      const rawBuf = await readBoundedBuffer(res, MAX_LEXICON_FILE_BYTES, fileName);
      if (ref === PINNED_COMMIT_SHA) {
        const expectedSha = PINNED_GIT_BLOB_SHA1[fileName];
        const actualSha = computeGitBlobSha1(rawBuf);
        if (expectedSha && actualSha !== expectedSha) {
          throw new Error(
            `Integrity check failed for ${fileName}: expected ${expectedSha}, got ${actualSha}`,
          );
        }
      }
      const text = new TextDecoder('utf-8').decode(rawBuf);
      for (const line of text.split(/\r?\n/)) {
        const word = line.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
        const norm = normalizeWord(word);
        const cpLen = [...norm].length;
        if (cpLen < 2 || [...word].length > 64 || isPureNoise(norm)) continue;
        if (!includeBroad && NOVEL_SAFE_EXCLUSIONS.has(norm)) continue;
        const entrySeverity =
          group.severity === 'block' ? (cpLen >= 3 ? 'block' : 'warn') : group.severity;
        if (!deduped.has(norm)) {
          deduped.set(norm, {
            word,
            norm,
            category: group.category,
            severity: entrySeverity,
            source: `github:Sensitive-lexicon@${ref.slice(0, 12)}/${fileName}`,
          });
          perCategoryFetched[group.category] += 1;
        }
      }
    }
  }

  return {
    lexiconBase,
    entries: [...deduped.values()],
    perCategoryFetched,
  };
}

async function importIntoDatabase(label, connectionString, entries) {
  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS sensitive_words (
        id BIGSERIAL PRIMARY KEY,
        word TEXT NOT NULL,
        word_normalized TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'general',
        severity TEXT NOT NULL DEFAULT 'block',
        source TEXT NOT NULL DEFAULT 'manual',
        enabled BOOLEAN NOT NULL DEFAULT true,
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    let inserted = 0;
    const chunkSize = 1000;
    for (let i = 0; i < entries.length; i += chunkSize) {
      const chunk = entries.slice(i, i + chunkSize);
      const valuesSql = [];
      const params = [];
      let p = 1;
      for (const item of chunk) {
        valuesSql.push(`($${p}, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, true, '')`);
        params.push(item.word, item.norm, item.category, item.severity, item.source);
        p += 5;
      }
      const res = await client.query(
        `INSERT INTO sensitive_words (word, word_normalized, category, severity, source, enabled, note)
         VALUES ${valuesSql.join(', ')}
         ON CONFLICT (word_normalized) DO NOTHING`,
        params,
      );
      inserted += res.rowCount ?? 0;
    }

    const totalRes = await client.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE enabled)::int AS enabled FROM sensitive_words`,
    );
    await client.query('COMMIT');

    return {
      target: label,
      inserted,
      skippedExisting: entries.length - inserted,
      dbTotalWords: totalRes.rows[0]?.total ?? 0,
      dbEnabledWords: totalRes.rows[0]?.enabled ?? 0,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

async function main() {
  const { target, explicitUrl, ref, includeBroad } = parseCliArgs(process.argv.slice(2));
  const envMap = readEnvFile(path.join(ROOT, '.env'));

  const targets = [];
  if (explicitUrl) {
    targets.push({ label: 'custom', url: toHostPostgresUrl(explicitUrl) });
  } else {
    const prodRaw = envMap.get('DATABASE_URL') || process.env.DATABASE_URL || '';
    const devRaw = envMap.get('DEV_DATABASE_URL') || process.env.DEV_DATABASE_URL || '';
    if (!prodRaw && !devRaw) {
      throw new Error('Missing DATABASE_URL / DEV_DATABASE_URL in .env or environment');
    }
    if (target === 'prod' || target === 'both') {
      targets.push({
        label: 'prod(inkwash)',
        url: toHostPostgresUrl(prodRaw || devRaw, 'inkwash'),
      });
    }
    if (target === 'dev' || target === 'both') {
      targets.push({
        label: 'dev(inkwash_dev)',
        url: toHostPostgresUrl(devRaw || prodRaw, 'inkwash_dev'),
      });
    }
  }
  if (!targets.length) {
    throw new Error('No target databases resolved for import');
  }

  const { lexiconBase, entries, perCategoryFetched } = await fetchLexiconEntries(ref, {
    includeBroad,
  });
  const results = [];
  for (const t of targets) {
    results.push(await importIntoDatabase(t.label, t.url, entries));
  }

  console.log(
    JSON.stringify(
      {
        source: lexiconBase,
        commitSha: ref,
        dedupedTotal: entries.length,
        perCategoryFetched,
        imports: results,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
