/**
 * Shared guardrails & hashing primitives used across Web Agent, CLI, and Inkfolio.
 * Single source of truth for green-paragraph immutability, content-fingerprint dedup,
 * slice-level similarity checks, and anti-lottery round budgets.
 */
import type { AlignedWindow } from '../schemas/inkwash.js';
import { parseParagraphs } from './paragraphs.js';

/** Fast FNV-1a 32-bit hex fingerprint (normalized whitespace optional). */
export function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function normalizeFingerprint(text: string): string {
  return fnv1aHex(text.replace(/\s+/gu, ''));
}

export interface GreenGuardResult {
  ok: boolean;
  violatedParagraphs: number[];
  message?: string;
}

/**
 * Verifies that paragraphs marked green by the latest scan remain byte-identical unless
 * explicitly allowed (`allowGreenRewrite: true`).
 */
export function checkGreenParagraphsGuard(params: {
  beforeContent: string;
  afterContent: string;
  windows: readonly AlignedWindow[];
  windowThreshold: number;
  touchedParagraphs?: readonly number[];
  allowGreenRewrite?: boolean;
}): GreenGuardResult {
  if (params.allowGreenRewrite || !params.windows.length) {
    return { ok: true, violatedParagraphs: [] };
  }
  const hotSet = new Set<number>();
  for (const w of params.windows) {
    if (w.aiProb >= params.windowThreshold) {
      for (const p of w.paragraphs) hotSet.add(p);
    }
  }
  if (!hotSet.size) return { ok: true, violatedParagraphs: [] };

  const beforeBlocks = parseParagraphs(params.beforeContent);
  const afterBlocks = parseParagraphs(params.afterContent);
  const candidates = params.touchedParagraphs?.length
    ? params.touchedParagraphs
    : beforeBlocks.map((b) => b.number);

  const violated: number[] = [];
  for (const pNum of candidates) {
    if (hotSet.has(pNum)) continue;
    const prev = beforeBlocks[pNum - 1]?.text;
    const next = afterBlocks[pNum - 1]?.text;
    if (prev !== undefined && next !== undefined && prev !== next) {
      violated.push(pNum);
    }
  }
  if (!violated.length) return { ok: true, violatedParagraphs: [] };
  return {
    ok: false,
    violatedParagraphs: violated,
    message: `绿段保护告警：第${violated.join('、')}段已达标绿段被改动（如确需修改请显式开启 allowGreenRewrite 或使用 replace_snippets 最小修词）。`,
  };
}

export interface WashRoundGuardState {
  fullRewriteCount: number;
  supplementalRounds: number;
  seenFingerprints: Set<string>;
}

export function createWashRoundGuardState(): WashRoundGuardState {
  return {
    fullRewriteCount: 0,
    supplementalRounds: 0,
    seenFingerprints: new Set<string>(),
  };
}

export function checkWashBudget(
  state: WashRoundGuardState,
  kind: 'full_rewrite' | 'supplemental',
  content: string,
  limits: { maxFullRewrites?: number; maxSupplementalRounds?: number } = {},
): { allowed: boolean; fingerprint: string; reason?: string } {
  const maxFull = limits.maxFullRewrites ?? 1;
  const maxSupp = limits.maxSupplementalRounds ?? 2;
  const fingerprint = `${kind}:${normalizeFingerprint(content)}`;
  if (state.seenFingerprints.has(fingerprint)) {
    return {
      allowed: false,
      fingerprint,
      reason: '检测到相同正文指纹重复提交，已拦截盲目重抽（请先修改策略或人工定点调整）。',
    };
  }
  if (kind === 'full_rewrite' && state.fullRewriteCount >= maxFull) {
    return {
      allowed: false,
      fingerprint,
      reason: `整章去味已达单章上限（${maxFull} 轮），请改用局部补刀（patch）或区段整洗（rewrite --paras）。`,
    };
  }
  if (kind === 'supplemental' && state.supplementalRounds >= maxSupp) {
    return {
      allowed: false,
      fingerprint,
      reason: `单章补充洗味闭环已达上限（${maxSupp} 轮），请停机向作者汇报当前结果。`,
    };
  }
  return { allowed: true, fingerprint };
}

export function recordWashBudget(
  state: WashRoundGuardState,
  kind: 'full_rewrite' | 'supplemental',
  fingerprint: string,
): void {
  state.seenFingerprints.add(fingerprint);
  if (kind === 'full_rewrite') state.fullRewriteCount += 1;
  else state.supplementalRounds += 1;
}
