import type {
  SensitiveWordCacheStatus,
  SensitiveWordCheckResult,
  SensitiveWordMatch,
  SensitiveWordPolicy,
} from '@inkwash/core';
import { SensitiveWordPolicySchema } from '@inkwash/core';
import type {
  ActiveSensitiveWordEntry,
  GatewayRepository,
  SensitiveWordsFingerprint,
} from '../db/repository.js';

interface AcNode {
  children: Map<string, number>;
  fail: number;
  outputs: MatchedPatternEntry[];
}

interface MatchedPatternEntry extends ActiveSensitiveWordEntry {
  patternKey: string;
  patternCpLen: number;
}

const ZERO_WIDTH_RE = /^[\u200B-\u200D\uFEFF]$/;
const WHITESPACE_RE = /^[ \t\u3000\r\n]$/;
const STRIP_WHITESPACE_GLOBAL_RE = /[ \t\u3000\r\n]+/g;

export function normalizeForSensitiveCheck(
  text: string,
  ignoreSpaces: boolean,
): { normalized: string; indexMap: number[] } {
  const chars: string[] = [];
  const indexMap: number[] = [];
  let origIdx = 0;

  for (const rawCp of text) {
    const cpLen = rawCp.length;
    if (!ZERO_WIDTH_RE.test(rawCp)) {
      const nfkc = rawCp.normalize('NFKC').toLowerCase();
      for (const ch of nfkc) {
        if (ignoreSpaces && WHITESPACE_RE.test(ch)) continue;
        chars.push(ch);
        indexMap.push(origIdx);
      }
    }
    origIdx += cpLen;
  }

  return {
    normalized: chars.join(''),
    indexMap,
  };
}

export class AhoCorasickMatcher {
  private readonly nodes: AcNode[] = [{ children: new Map(), fail: 0, outputs: [] }];
  readonly wordCount: number;

  constructor(entries: readonly ActiveSensitiveWordEntry[], options?: { ignoreSpaces?: boolean }) {
    const ignoreSpaces = options?.ignoreSpaces ?? false;
    const seenPattern = new Map<string, MatchedPatternEntry>();
    let uniqueCount = 0;

    for (const entry of entries) {
      if (!entry.wordNormalized) continue;
      const pattern = ignoreSpaces
        ? entry.wordNormalized.replace(STRIP_WHITESPACE_GLOBAL_RE, '')
        : entry.wordNormalized;
      if (!pattern) continue;

      const existing = seenPattern.get(pattern);
      if (existing) {
        // Ensure 'block' severity takes precedence if two words collapse under space stripping.
        if (existing.severity !== 'block' && entry.severity === 'block') {
          existing.severity = 'block';
          existing.word = entry.word;
          existing.category = entry.category;
        }
        continue;
      }

      const item: MatchedPatternEntry = {
        ...entry,
        patternKey: pattern,
        patternCpLen: [...pattern].length,
      };
      seenPattern.set(pattern, item);
      uniqueCount += 1;

      let state = 0;
      for (const ch of pattern) {
        const node = this.nodes[state]!;
        let next = node.children.get(ch);
        if (next === undefined) {
          next = this.nodes.length;
          this.nodes.push({ children: new Map(), fail: 0, outputs: [] });
          node.children.set(ch, next);
        }
        state = next;
      }
      this.nodes[state]!.outputs.push(item);
    }

    this.wordCount = uniqueCount;
    this.buildFailureLinks();
  }

  private buildFailureLinks(): void {
    const queue: number[] = [];
    const root = this.nodes[0]!;
    for (const childState of root.children.values()) {
      this.nodes[childState]!.fail = 0;
      queue.push(childState);
    }

    let head = 0;
    while (head < queue.length) {
      const currState = queue[head++]!;
      const currNode = this.nodes[currState]!;

      for (const [ch, targetState] of currNode.children.entries()) {
        let fallback = currNode.fail;
        while (fallback !== 0 && !this.nodes[fallback]!.children.has(ch)) {
          fallback = this.nodes[fallback]!.fail;
        }
        const nextFail = this.nodes[fallback]!.children.get(ch) ?? 0;
        this.nodes[targetState]!.fail = nextFail === targetState ? 0 : nextFail;

        const failOutputs = this.nodes[this.nodes[targetState]!.fail]!.outputs;
        if (failOutputs.length > 0) {
          this.nodes[targetState]!.outputs = [...this.nodes[targetState]!.outputs, ...failOutputs];
        }
        queue.push(targetState);
      }
    }
  }

  scan(
    normalizedText: string,
    indexMap: readonly number[],
    options?: { maxMatches?: number },
  ): { matches: SensitiveWordMatch[]; totalHits: number; hasBlockMatch: boolean } {
    if (this.wordCount === 0 || !normalizedText) {
      return { matches: [], totalHits: 0, hasBlockMatch: false };
    }

    const maxMatches = options?.maxMatches ?? 50;
    const grouped = new Map<string, SensitiveWordMatch>();
    let totalHits = 0;
    let hasBlockMatch = false;
    let state = 0;

    // Track per-code-point index matching indexMap
    let normPos = 0;
    for (const ch of normalizedText) {
      while (state !== 0 && !this.nodes[state]!.children.has(ch)) {
        state = this.nodes[state]!.fail;
      }
      state = this.nodes[state]!.children.get(ch) ?? 0;

      const outs = this.nodes[state]!.outputs;
      if (outs.length > 0) {
        for (const out of outs) {
          totalHits += 1;
          if (out.severity === 'block') {
            hasBlockMatch = true;
          }
          const startNormIdx = Math.max(0, normPos - out.patternCpLen + 1);
          const origPos = indexMap[startNormIdx] ?? 0;

          const existing = grouped.get(out.patternKey);
          if (existing) {
            existing.count += 1;
            if (existing.positions.length < 5) {
              existing.positions.push(origPos);
            }
          } else if (grouped.size < maxMatches) {
            grouped.set(out.patternKey, {
              word: out.word,
              category: out.category,
              severity: out.severity,
              count: 1,
              positions: [origPos],
            });
          } else if (out.severity === 'block') {
            // Ensure 'block' matches cannot be hidden from returned previews by preceding 'warn' matches.
            for (const [k, v] of grouped) {
              if (v.severity !== 'block') {
                grouped.delete(k);
                grouped.set(out.patternKey, {
                  word: out.word,
                  category: out.category,
                  severity: out.severity,
                  count: 1,
                  positions: [origPos],
                });
                break;
              }
            }
          }
        }
      }
      normPos += 1;
    }

    return {
      matches: [...grouped.values()],
      totalHits,
      hasBlockMatch,
    };
  }
}

const FINGERPRINT_TTL_MS = 60_000;

export class SensitiveWordCache {
  private exactMatcher = new AhoCorasickMatcher([], { ignoreSpaces: false });
  private spaceAgnosticMatcher = new AhoCorasickMatcher([], { ignoreSpaces: true });
  private activeWordCount = 0;
  private policy: SensitiveWordPolicy = SensitiveWordPolicySchema.parse({});
  private version = 0;
  private loadedAt: string | null = null;
  private fingerprint: SensitiveWordsFingerprint = { count: 0, maxUpdatedAt: null };
  private lastCheckedAt = 0;
  private inflightRefresh: Promise<void> | null = null;

  constructor(private readonly repository: GatewayRepository) {}

  async init(): Promise<void> {
    await this.reload();
  }

  async reload(): Promise<SensitiveWordCacheStatus> {
    const [entries, policy, fingerprint] = await Promise.all([
      this.repository.listActiveSensitiveWords(),
      this.repository.getSensitiveWordPolicy(),
      this.repository.getSensitiveWordsFingerprint(),
    ]);
    this.exactMatcher = new AhoCorasickMatcher(entries, { ignoreSpaces: false });
    this.spaceAgnosticMatcher = new AhoCorasickMatcher(entries, { ignoreSpaces: true });
    this.activeWordCount = this.exactMatcher.wordCount;
    this.policy = policy;
    this.fingerprint = fingerprint;
    this.version += 1;
    this.loadedAt = new Date().toISOString();
    this.lastCheckedAt = Date.now();
    return this.getStatus();
  }

  async ensureFresh(): Promise<void> {
    if (Date.now() - this.lastCheckedAt < FINGERPRINT_TTL_MS) {
      return;
    }
    if (!this.inflightRefresh) {
      this.inflightRefresh = (async () => {
        try {
          const [nextFp, nextPolicy] = await Promise.all([
            this.repository.getSensitiveWordsFingerprint(),
            this.repository.getSensitiveWordPolicy(),
          ]);
          this.policy = nextPolicy;
          const changed =
            nextFp.count !== this.fingerprint.count ||
            nextFp.maxUpdatedAt !== this.fingerprint.maxUpdatedAt;
          if (changed) {
            await this.reload();
          } else {
            this.lastCheckedAt = Date.now();
          }
        } finally {
          this.inflightRefresh = null;
        }
      })();
    }
    await this.inflightRefresh;
  }

  getPolicy(): SensitiveWordPolicy {
    return { ...this.policy };
  }

  getStatus(): SensitiveWordCacheStatus {
    return {
      cachedWordCount: this.activeWordCount,
      version: this.version,
      loadedAt: this.loadedAt,
    };
  }

  check(text: string, options?: { maxMatches?: number }): SensitiveWordCheckResult {
    const t0 = performance.now();
    const { normalized, indexMap } = normalizeForSensitiveCheck(text, this.policy.ignoreSpaces);
    const activeMatcher = this.policy.ignoreSpaces ? this.spaceAgnosticMatcher : this.exactMatcher;
    const { matches, totalHits, hasBlockMatch } = activeMatcher.scan(normalized, indexMap, options);
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
    const blocked = this.policy.enabled && this.policy.action === 'block' && hasBlockMatch;

    return {
      blocked,
      hasMatches: matches.length > 0 || totalHits > 0,
      totalHits,
      matches,
      cacheWordCount: this.activeWordCount,
      elapsedMs,
    };
  }
}
