import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from '../config.js';
import { MemoryGatewayRepository } from '../db/memory-repository.js';
import {
  AhoCorasickMatcher,
  normalizeForSensitiveCheck,
  SensitiveWordCache,
} from './sensitive-words.js';

describe('AhoCorasick sensitive word matcher and in-memory cache', () => {
  it('matches multiple words, normalizes NFKC/case/zero-width, and handles space evasion', () => {
    const matcher = new AhoCorasickMatcher(
      [
        { word: '违禁词甲', wordNormalized: '违禁词甲', category: 'general', severity: 'block' },
        { word: 'Test Ban', wordNormalized: 'test ban', category: 'custom', severity: 'warn' },
      ],
      { ignoreSpaces: true },
    );

    const raw = '正常小说段落，夹带了Ｔｅｓｔ Ｂａｎ和违\u200B禁 词　甲以及违禁词甲。';
    const { normalized, indexMap } = normalizeForSensitiveCheck(raw, true);
    const { matches, totalHits } = matcher.scan(normalized, indexMap);

    expect(matcher.wordCount).toBe(2);
    expect(totalHits).toBe(3);
    expect(matches).toHaveLength(2);
    expect(matches.find((m) => m.word === '违禁词甲')?.count).toBe(2);
    expect(matches.find((m) => m.word === 'Test Ban')?.count).toBe(1);

    // Newline evasion is caught when ignoreSpaces is enabled, while exact mode preserves line boundaries
    const crossLine = normalizeForSensitiveCheck('违禁\r\n词甲', true);
    expect(matcher.scan(crossLine.normalized, crossLine.indexMap).totalHits).toBe(1);
    const exactMatcher = new AhoCorasickMatcher(
      [{ word: '违禁词甲', wordNormalized: '违禁词甲', category: 'general', severity: 'block' }],
      { ignoreSpaces: false },
    );
    const exactCrossLine = normalizeForSensitiveCheck('违禁\n词甲', false);
    expect(exactMatcher.scan(exactCrossLine.normalized, exactCrossLine.indexMap).totalHits).toBe(0);
  });

  it('excludes disabled words and updates in-memory cache on reload', async () => {
    const config = loadGatewayConfig({ NODE_ENV: 'test' });
    const repo = new MemoryGatewayRepository(config);
    await repo.init();

    const w1 = await repo.createSensitiveWord({
      word: '测试拦截词',
      category: 'custom',
      severity: 'block',
      enabled: true,
      note: '',
    });
    await repo.createSensitiveWord({
      word: '仅告警词条',
      category: 'ads',
      severity: 'warn',
      enabled: true,
      note: '',
    });
    await repo.createSensitiveWord({
      word: '停用测试词',
      category: 'general',
      severity: 'block',
      enabled: false,
      note: '',
    });

    const cache = new SensitiveWordCache(repo);
    await cache.init();

    expect(cache.getStatus().cachedWordCount).toBe(2);

    const hitDisabled = cache.check('这段包含停用测试词的内容。');
    expect(hitDisabled.hasMatches).toBe(false);
    expect(hitDisabled.blocked).toBe(false);

    const hitWarnOnly = cache.check('这段包含仅告警词条的内容。');
    expect(hitWarnOnly.hasMatches).toBe(true);
    expect(hitWarnOnly.blocked).toBe(false);

    const hitBlock = cache.check('这段包含测试拦截词的内容。');
    expect(hitBlock.hasMatches).toBe(true);
    expect(hitBlock.blocked).toBe(true);

    await repo.updateSensitiveWord(w1.id, { enabled: false });
    await cache.reload();
    expect(cache.getStatus().cachedWordCount).toBe(1);
    expect(cache.check('这段包含测试拦截词的内容。').hasMatches).toBe(false);
  });
});
