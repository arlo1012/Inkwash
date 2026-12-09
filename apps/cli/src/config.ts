import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import {
  defaultInkwashPolicy,
  INKWASH_TARGET_LEVELS,
  type InkwashMode,
  type InkwashPolicyConfig,
  type TargetLevel,
} from '@inkwash/core';

export type FidelityMode = 'preserve' | 'reconstruct';
export type Lora2GateMode = 'audit_only' | 'soft' | 'hard';

export interface TargetLevelConfig {
  label?: string;
  skip_threshold_segment: number;
  skip_threshold_window_max: number;
  target_window_pass_rate: number;
  temperature?: number;
  surgical_threshold?: number;
  surgical_temperature?: number;
  surgical_max_rounds?: number;
  surgical_best_of?: number;
}

export interface CliConfig {
  transport: 'direct' | 'gateway';
  base_url?: string;
  api_key?: string;
  api_key_file?: string;
  api_key_env?: string;
  modal_proxy_key?: string;
  modal_proxy_secret?: string;
  allow_insecure_http?: boolean;
  model_id?: string;
  lock_file?: string;
  inkwash_mode: InkwashMode;
  target_level: TargetLevel;
  max_llm_attempts: number;
  single_chapter_max_chars: number;
  hard_api_max_chars: number;
  known_entities?: string[];
  thresholds?: Partial<TargetLevelConfig>;
  timeouts_sec: {
    health: number;
    scan: number;
    surgical: number;
    rewrite: number;
  };
  scan_params: {
    include_windows: boolean;
    include_paragraphs: boolean;
    window_chars: number;
    top_k_paragraphs: number;
    temp: number;
  };
  rewrite_params: {
    chunk_chars: number;
    top_p: number;
    min_p: number;
    repetition_penalty: number;
    pass1_best_of: number;
    fidelity_mode: FidelityMode;
    lora2_gate_mode: Lora2GateMode;
    pass2_mode: 'sliding' | 'block';
    surgical_second_pass: boolean;
    surgical_sliding_window: boolean;
    surgical_max_blocks: number;
    max_elapsed_sec: number;
    coalesce_micro_paragraphs: boolean;
    prev_context_chars: number;
    max_length_drift_ratio: number;
  };
  target_levels: Record<TargetLevel, TargetLevelConfig>;
}

export interface ResolvedConfigMeta {
  sources: Array<{ layer: string; path: string }>;
  ignored_project_keys: string[];
  api_key_configured: boolean;
  api_key_source: string;
  _api_key_secret: string;
}

const SAFE_PROJECT_CONFIG_KEYS = new Set([
  'inkwash_mode',
  'target_level',
  'max_llm_attempts',
  'single_chapter_max_chars',
  'hard_api_max_chars',
  'thresholds',
  'scan_params',
  'rewrite_params',
  'known_entities',
]);

export const DEFAULT_LOCK_FILE = join(homedir(), '.cache', 'inkwash', 'service.lock');
export const GLOBAL_CONFIG_DEFAULT = join(homedir(), '.config', 'inkwash', 'config.json');

export function expandHome(rawPath: string): string {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

export function redactSecret(text: string, secret: string): string {
  const s = (secret || '').trim();
  if (!s) return text;
  return text.split(s).join('[REDACTED]');
}

function buildBuiltinDefaults(): CliConfig {
  const targetLevels = {} as Record<TargetLevel, TargetLevelConfig>;
  for (const [id, preset] of Object.entries(INKWASH_TARGET_LEVELS) as Array<
    [TargetLevel, (typeof INKWASH_TARGET_LEVELS)[TargetLevel]]
  >) {
    targetLevels[id] = {
      label: preset.label,
      skip_threshold_segment: preset.thresholds.skipThresholdSegment,
      skip_threshold_window_max: preset.thresholds.skipThresholdWindowMax,
      target_window_pass_rate: preset.thresholds.targetWindowPassRate,
      ...(preset.thresholds.temperature !== undefined
        ? { temperature: preset.thresholds.temperature }
        : {}),
      ...(preset.thresholds.surgicalThreshold !== undefined
        ? { surgical_threshold: preset.thresholds.surgicalThreshold }
        : {}),
      ...(preset.thresholds.surgicalTemperature !== undefined
        ? { surgical_temperature: preset.thresholds.surgicalTemperature }
        : {}),
      ...(preset.thresholds.surgicalMaxRounds !== undefined
        ? { surgical_max_rounds: preset.thresholds.surgicalMaxRounds }
        : {}),
      ...(preset.thresholds.surgicalBestOf !== undefined
        ? { surgical_best_of: preset.thresholds.surgicalBestOf }
        : {}),
    };
  }
  return {
    transport: 'direct',
    inkwash_mode: 'engine-auto',
    target_level: 'balanced',
    max_llm_attempts: 2,
    single_chapter_max_chars: 15000,
    hard_api_max_chars: 30000,
    timeouts_sec: { health: 210, scan: 210, surgical: 240, rewrite: 480 },
    scan_params: {
      include_windows: true,
      include_paragraphs: true,
      window_chars: 265,
      top_k_paragraphs: 12,
      temp: 0.9,
    },
    rewrite_params: {
      chunk_chars: 650,
      top_p: 0.92,
      min_p: 0.01,
      repetition_penalty: 1.04,
      pass1_best_of: 3,
      fidelity_mode: 'preserve',
      lora2_gate_mode: 'soft',
      pass2_mode: 'sliding',
      surgical_second_pass: true,
      surgical_sliding_window: true,
      surgical_max_blocks: 16,
      max_elapsed_sec: 300,
      coalesce_micro_paragraphs: false,
      prev_context_chars: 180,
      max_length_drift_ratio: 0.35,
    },
    target_levels: targetLevels,
  };
}

function findBundledDefaultsPath(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      resolve(here, '../config/defaults.json'),
      resolve(here, '../../../skills/inkwash/config/defaults.json'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  } catch {
    // ignore
  }
  return null;
}

function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined || v === null) continue;
    if (
      typeof v === 'object' &&
      !Array.isArray(v) &&
      typeof out[k] === 'object' &&
      out[k] !== null &&
      !Array.isArray(out[k])
    ) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

export function loadDefaults(): { cfg: CliConfig; path: string } {
  const builtin = buildBuiltinDefaults();
  const diskPath = findBundledDefaultsPath();
  if (diskPath) {
    try {
      const parsed = JSON.parse(readFileSync(diskPath, 'utf-8')) as Record<string, unknown>;
      return { cfg: deepMerge(builtin as unknown as Record<string, unknown>, parsed) as unknown as CliConfig, path: diskPath };
    } catch {
      // fall back to builtin
    }
  }
  return { cfg: builtin, path: 'builtin(@inkwash/core)' };
}

function parseDotenv(filePath: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.length >= 2 && val[0] === val[val.length - 1] && (val[0] === '"' || val[0] === "'")) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

function parseBoolEnv(val: string | undefined): boolean | undefined {
  if (val === undefined) return undefined;
  const norm = val.trim().toLowerCase();
  if (norm === '1' || norm === 'true' || norm === 'yes') return true;
  if (norm === '0' || norm === 'false' || norm === 'no') return false;
  return undefined;
}

function envDictToConfig(env: Record<string, string | undefined>): Record<string, unknown> {
  const cfg: Record<string, unknown> = {};
  if (env.INKWASH_TRANSPORT?.trim()) cfg.transport = env.INKWASH_TRANSPORT.trim();
  const baseUrl = env.INKWASH_BASE_URL || env.INKWASH_UPSTREAM_BASE_URL;
  if (baseUrl?.trim()) cfg.base_url = baseUrl.trim();
  if (env.INKWASH_API_KEY?.trim()) cfg.api_key = env.INKWASH_API_KEY.trim();
  if (env.INKWASH_API_KEY_FILE?.trim()) cfg.api_key_file = env.INKWASH_API_KEY_FILE.trim();
  if (env.MODAL_PROXY_KEY?.trim()) cfg.modal_proxy_key = env.MODAL_PROXY_KEY.trim();
  if (env.MODAL_PROXY_SECRET?.trim()) cfg.modal_proxy_secret = env.MODAL_PROXY_SECRET.trim();
  const allowHttp = parseBoolEnv(env.INKWASH_ALLOW_INSECURE_HTTP);
  if (allowHttp !== undefined) cfg.allow_insecure_http = allowHttp;
  if (env.INKWASH_MODE?.trim()) cfg.inkwash_mode = env.INKWASH_MODE.trim();
  if (env.INKWASH_TARGET_LEVEL?.trim()) cfg.target_level = env.INKWASH_TARGET_LEVEL.trim();
  if (env.INKWASH_MODEL_ID?.trim()) cfg.model_id = env.INKWASH_MODEL_ID.trim();
  if (env.INKWASH_LOCK_FILE?.trim()) cfg.lock_file = env.INKWASH_LOCK_FILE.trim();
  if (env.INKWASH_MAX_LLM_ATTEMPTS?.trim()) {
    const n = Number.parseInt(env.INKWASH_MAX_LLM_ATTEMPTS, 10);
    if (Number.isFinite(n)) cfg.max_llm_attempts = n;
  }
  if (env.INKWASH_SINGLE_CHAPTER_MAX_CHARS?.trim()) {
    const n = Number.parseInt(env.INKWASH_SINGLE_CHAPTER_MAX_CHARS, 10);
    if (Number.isFinite(n)) cfg.single_chapter_max_chars = n;
  }
  const timeouts: Record<string, number> = {};
  const map: Array<[string, string]> = [
    ['INKWASH_HEALTH_TIMEOUT_MS', 'health'],
    ['INKWASH_SCAN_TIMEOUT_MS', 'scan'],
    ['INKWASH_SURGICAL_TIMEOUT_MS', 'surgical'],
    ['INKWASH_REWRITE_TIMEOUT_MS', 'rewrite'],
  ];
  for (const [envKey, targetKey] of map) {
    const raw = env[envKey];
    if (raw) {
      const ms = Number.parseInt(raw, 10);
      if (Number.isFinite(ms)) timeouts[targetKey] = Math.max(5, Math.floor(ms / 1000));
    }
  }
  if (Object.keys(timeouts).length > 0) cfg.timeouts_sec = timeouts;
  return cfg;
}

function findProjectConfigFiles(startDir: string): Array<{ kind: 'project_json' | 'project_env'; path: string }> {
  const home = resolve(homedir());
  let cur = resolve(startDir);
  const chain: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    chain.push(cur);
    const parent = dirname(cur);
    if (existsSync(join(cur, '.git')) || cur === home || parent === cur) break;
    cur = parent;
  }
  const found: Array<{ kind: 'project_json' | 'project_env'; path: string }> = [];
  for (const folder of chain.reverse()) {
    const jsonPath = join(folder, '.inkwash.json');
    if (existsSync(jsonPath)) found.push({ kind: 'project_json', path: jsonPath });
    const envPath = join(folder, '.inkwash.env');
    if (existsSync(envPath)) found.push({ kind: 'project_env', path: envPath });
  }
  return found;
}

export function normalizeOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (!u.protocol || !u.host) return null;
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}`;
  } catch {
    return null;
  }
}

export function resolveConfig(options?: {
  cwd?: string;
  configPath?: string;
  cliOverrides?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
}): { cfg: CliConfig; meta: ResolvedConfigMeta } {
  const env = options?.env ?? process.env;
  const defaults = loadDefaults();
  let cfg = defaults.cfg as unknown as Record<string, unknown>;
  const sources: Array<{ layer: string; path: string }> = [
    { layer: 'defaults', path: defaults.path },
  ];
  const ignoredProjectKeys: string[] = [];
  let globalData: Record<string, unknown> = {};

  const envCfgOverride = env.INKWASH_CONFIG;
  const globalCandidate = expandHome(
    options?.configPath || envCfgOverride || GLOBAL_CONFIG_DEFAULT,
  );
  if (existsSync(globalCandidate)) {
    const parsed = JSON.parse(readFileSync(globalCandidate, 'utf-8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      globalData = { ...(parsed as Record<string, unknown>) };
      cfg = deepMerge(cfg, globalData);
      sources.push({ layer: 'global_json', path: globalCandidate });
    }
  } else if (options?.configPath) {
    throw new Error(`指定的配置文件不存在: ${globalCandidate}`);
  }

  for (const item of findProjectConfigFiles(options?.cwd ?? process.cwd())) {
    if (item.kind === 'project_json') {
      const parsed = JSON.parse(readFileSync(item.path, 'utf-8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const safeSubset: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (SAFE_PROJECT_CONFIG_KEYS.has(k)) {
            safeSubset[k] = v;
          } else {
            ignoredProjectKeys.push(`.inkwash.json:${k}`);
          }
        }
        if (Object.keys(safeSubset).length > 0) {
          cfg = deepMerge(cfg, safeSubset);
          sources.push({ layer: item.kind, path: item.path });
        }
      }
    } else {
      const mapped = envDictToConfig(parseDotenv(item.path));
      const safeSubset: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(mapped)) {
        if (SAFE_PROJECT_CONFIG_KEYS.has(k)) {
          safeSubset[k] = v;
        } else {
          ignoredProjectKeys.push(`.inkwash.env:${k}`);
        }
      }
      if (Object.keys(safeSubset).length > 0) {
        cfg = deepMerge(cfg, safeSubset);
        sources.push({ layer: item.kind, path: item.path });
      }
    }
  }

  const procMapped = envDictToConfig(env);
  if (Object.keys(procMapped).length > 0) {
    cfg = deepMerge(cfg, procMapped);
    sources.push({ layer: 'env', path: 'process.env(INKWASH_*)' });
  }

  if (options?.cliOverrides) {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(options.cliOverrides)) {
      if (v !== undefined && v !== null) cleaned[k] = v;
    }
    if (Object.keys(cleaned).length > 0) {
      cfg = deepMerge(cfg, cleaned);
      sources.push({ layer: 'cli', path: 'argv' });
    }
  }

  const envHasKey = Boolean(procMapped.api_key || procMapped.api_key_file);
  const globalHasKey = ['api_key', 'api_key_file', 'api_key_env'].some(
    (k) => typeof globalData[k] === 'string' && String(globalData[k]).trim().length > 0,
  );
  const globalOrigin = normalizeOrigin(
    typeof globalData.base_url === 'string' ? globalData.base_url : undefined,
  );
  const effectiveOrigin = normalizeOrigin(
    typeof cfg.base_url === 'string' ? cfg.base_url : undefined,
  );
  const allowGlobalKey = Boolean(globalOrigin && effectiveOrigin && globalOrigin === effectiveOrigin);

  let apiKey = '';
  let apiKeySource = 'none';
  if (envHasKey) {
    if (typeof procMapped.api_key === 'string' && procMapped.api_key.trim()) {
      apiKey = procMapped.api_key.trim();
      apiKeySource = 'env';
    } else if (typeof procMapped.api_key_file === 'string' && procMapped.api_key_file.trim()) {
      const kf = expandHome(procMapped.api_key_file.trim());
      if (existsSync(kf)) {
        apiKey = readFileSync(kf, 'utf-8').trim();
        apiKeySource = `file:${kf}`;
      } else {
        apiKeySource = `missing_file:${kf}`;
      }
    }
  } else if (globalHasKey) {
    if (!allowGlobalKey) {
      apiKeySource = 'blocked_cross_origin_global_key';
      delete cfg.api_key;
      delete cfg.api_key_file;
      delete cfg.api_key_env;
      delete cfg.modal_proxy_key;
      delete cfg.modal_proxy_secret;
    } else if (typeof globalData.api_key === 'string' && globalData.api_key.trim()) {
      apiKey = globalData.api_key.trim();
      apiKeySource = 'global_config';
    } else if (typeof globalData.api_key_file === 'string' && globalData.api_key_file.trim()) {
      const kf = expandHome(globalData.api_key_file.trim());
      if (existsSync(kf)) {
        apiKey = readFileSync(kf, 'utf-8').trim();
        apiKeySource = `file:${kf}`;
      } else {
        apiKeySource = `missing_file:${kf}`;
      }
    } else if (typeof globalData.api_key_env === 'string' && globalData.api_key_env.trim()) {
      const envName = globalData.api_key_env.trim();
      const val = (env[envName] || '').trim();
      if (val) {
        apiKey = val;
        apiKeySource = `env:${envName}`;
      }
    }
  }

  return {
    cfg: cfg as unknown as CliConfig,
    meta: {
      sources,
      ignored_project_keys: ignoredProjectKeys,
      api_key_configured: Boolean(apiKey),
      api_key_source: apiKeySource,
      _api_key_secret: apiKey,
    },
  };
}

export function isLoopbackHost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === 'localhost' || clean === '::1') return true;
  if (isIP(clean) === 4 && clean.startsWith('127.')) return true;
  if (clean === '0:0:0:0:0:0:0:1') return true;
  return false;
}

export function validateTransportUrl(rawUrl: string, allowInsecureHttp = false): string {
  const cleaned = (rawUrl || '').trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`不安全的服务端点 URL（仅支持 https:// 或回环 http://）: ${rawUrl}`);
  }
  const scheme = parsed.protocol.toLowerCase();
  if ((scheme !== 'https:' && scheme !== 'http:') || !parsed.hostname) {
    throw new Error(`不安全的服务端点 URL（仅支持 https:// 或回环 http://）: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('服务端点 URL 不允许内嵌账号密码');
  }
  if (scheme === 'http:' && !isLoopbackHost(parsed.hostname) && !allowInsecureHttp) {
    throw new Error(
      `安全策略拦截非回环明文 HTTP 端点: ${cleaned}（请改用 https://，或确属受信任内网时显式传 --allow-insecure-http / 设置 INKWASH_ALLOW_INSECURE_HTTP=1）`,
    );
  }
  return cleaned;
}

export function cliConfigToCorePolicy(cfg: CliConfig): InkwashPolicyConfig {
  const targetLevel: TargetLevel = cfg.target_level ?? 'balanced';
  const inkwashMode: InkwashMode = cfg.inkwash_mode ?? 'engine-auto';
  const base = defaultInkwashPolicy(targetLevel, inkwashMode);
  const levelCfg = cfg.target_levels?.[targetLevel];
  const thresh = { ...(levelCfg ?? {}), ...(cfg.thresholds ?? {}) };
  const rw = cfg.rewrite_params;
  return {
    ...base,
    targetLevel,
    inkwashMode,
    maxLlmAttempts: cfg.max_llm_attempts ?? base.maxLlmAttempts,
    skipThresholdSegment: thresh.skip_threshold_segment ?? base.skipThresholdSegment,
    skipThresholdWindowMax: thresh.skip_threshold_window_max ?? base.skipThresholdWindowMax,
    targetWindowPassRate: thresh.target_window_pass_rate ?? base.targetWindowPassRate,
    temperature: thresh.temperature ?? base.temperature,
    surgicalThreshold: thresh.surgical_threshold ?? base.surgicalThreshold,
    surgicalTemperature: thresh.surgical_temperature ?? base.surgicalTemperature,
    surgicalMaxRounds: thresh.surgical_max_rounds ?? base.surgicalMaxRounds,
    surgicalBestOf: thresh.surgical_best_of ?? base.surgicalBestOf,
    chunkChars: rw?.chunk_chars ?? base.chunkChars,
    topP: rw?.top_p ?? base.topP,
    minP: rw?.min_p ?? base.minP,
    repetitionPenalty: rw?.repetition_penalty ?? base.repetitionPenalty,
    pass1BestOf: rw?.pass1_best_of ?? base.pass1BestOf,
    fidelityMode: rw?.fidelity_mode ?? base.fidelityMode,
    lora2GateMode: rw?.lora2_gate_mode ?? base.lora2GateMode,
    surgicalSecondPass: rw?.surgical_second_pass ?? base.surgicalSecondPass,
    surgicalMaxBlocks: rw?.surgical_max_blocks ?? base.surgicalMaxBlocks,
    maxElapsedSec: rw?.max_elapsed_sec ?? base.maxElapsedSec,
    coalesceMicroParagraphs: rw?.coalesce_micro_paragraphs ?? base.coalesceMicroParagraphs,
    prevContextChars: rw?.prev_context_chars ?? base.prevContextChars,
    maxLengthDriftRatio: rw?.max_length_drift_ratio ?? base.maxLengthDriftRatio,
  };
}

const CHAPTER_HEADING_RE =
  /^[ \t\u3000]*(?:###?[ \t\u3000]*)?第[ \t\u3000]*[0-9零一二三四五六七八九十百千万两〇]+[ \t\u3000]*[章节回卷集话](?:[ \t\u3000：:\-—][^\r\n]*)?$/gmu;

export function validateSingleChapter(
  text: string,
  options?: {
    maxChars?: number;
    hardApiMaxChars?: number;
    allowLong?: boolean;
    forceSingle?: boolean;
  },
): { chars: number; headingCount: number } {
  const maxChars = options?.maxChars ?? 15000;
  const hardApiMaxChars = options?.hardApiMaxChars ?? 30000;
  const allowLong = options?.allowLong ?? false;
  const forceSingle = options?.forceSingle ?? false;

  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  const nonWs = normalized.replace(/\s+/gu, '');
  if (nonWs.length < 20) {
    throw new Error('正文过短（非空白字符不足 20 字），请传入完整单章正文。');
  }
  const effectiveLimit = allowLong ? hardApiMaxChars : Math.min(maxChars, hardApiMaxChars);
  if (normalized.length > effectiveLimit) {
    throw new Error(
      `输入长度 ${normalized.length} 字超过单章上限 ${effectiveLimit} 字；本工具仅支持单次处理单个章节，请在外层按章拆分后再调用（或检查 single_chapter_max_chars）。`,
    );
  }
  const headings: Array<{ pos: number; title: string }> = [];
  for (const m of normalized.matchAll(CHAPTER_HEADING_RE)) {
    headings.push({ pos: m.index ?? 0, title: m[0].trim() });
  }
  if (!forceSingle && headings.length >= 2) {
    const distinctStarts: number[] = [headings[0]!.pos];
    for (const h of headings.slice(1)) {
      if (h.pos - distinctStarts[distinctStarts.length - 1]! >= 300) {
        distinctStarts.push(h.pos);
      }
    }
    if (distinctStarts.length >= 2) {
      const titles = headings
        .slice(0, 3)
        .map((h) => h.title.slice(0, 24))
        .join(' / ');
      throw new Error(
        `检测到多章拼接标题（${titles}），本工具严格限制单次仅传单章；请拆成单章后逐章调用（如确系章内回忆标题，可加 --force-single）。`,
      );
    }
  }
  return { chars: normalized.length, headingCount: headings.length };
}

export function parseParaSpec(spec: string, totalParagraphs: number): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const rawPart of (spec || '').split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    let a: number;
    let b: number;
    if (part.includes('-')) {
      const [aStr, bStr] = part.split('-', 2);
      a = Number.parseInt(aStr!.trim(), 10);
      b = Number.parseInt(bStr!.trim(), 10);
    } else {
      a = Number.parseInt(part, 10);
      b = a;
    }
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > totalParagraphs) {
      throw new Error(`段落范围越界：${part}（全文共 ${totalParagraphs} 段）`);
    }
    ranges.push({ from: a, to: b });
  }
  if (ranges.length === 0) {
    throw new Error('未指定有效段号，请使用如 --paras 3,7-9');
  }
  ranges.sort((x, y) => x.from - y.from || x.to - y.to);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i]!.from <= ranges[i - 1]!.to) {
      throw new Error(
        `段号范围重叠：${ranges[i - 1]!.from}-${ranges[i - 1]!.to} 与 ${ranges[i]!.from}-${ranges[i]!.to}`,
      );
    }
  }
  return ranges;
}

export function resolveEntities(rawArg: string | undefined, cfg: CliConfig): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(cfg.known_entities)) {
    for (const item of cfg.known_entities) {
      const s = String(item).trim();
      if (s.length >= 2 && s.length <= 16 && !seen.has(s)) {
        seen.add(s);
        merged.push(s);
      }
    }
  }
  for (const raw of (rawArg || '').split(',')) {
    const s = raw.trim();
    if (s.length >= 2 && s.length <= 16 && !seen.has(s)) {
      seen.add(s);
      merged.push(s);
    }
  }
  return merged;
}

export function resolvePathArg(rawPath: string): string {
  const expanded = expandHome(rawPath);
  return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}
