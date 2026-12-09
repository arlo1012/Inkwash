import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadDefaults,
  redactSecret,
  resolveConfig,
  validateSingleChapter,
  validateTransportUrl,
} from './config.js';
import { InkwashTransport } from './transport.js';
import { runCli } from './index.js';

function startHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; url: string }> {
  return new Promise((resolvePromise) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('unexpected address');
      resolvePromise({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.closeAllConnections();
    server.close(() => resolvePromise());
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf-8')));
  });
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const data = Buffer.from(JSON.stringify(payload), 'utf-8');
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': String(data.length),
  });
  res.end(data);
}

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'inkwash-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('@inkwash/cli config & security', () => {
  it('enforces 4-layer precedence, SEC-04 project isolation, and cross-origin key blocking', () => {
    const root = makeTmpDir();
    const globalCfg = join(root, 'global.json');
    writeFileSync(
      globalCfg,
      JSON.stringify({
        base_url: 'https://global.example.test',
        api_key: 'super-secret-xyz',
        inkwash_mode: 'engine-auto',
      }),
    );
    const projDir = join(root, 'proj', 'sub');
    mkdirSync(projDir, { recursive: true });
    mkdirSync(join(root, 'proj', '.git'));
    writeFileSync(
      join(root, 'proj', '.inkwash.json'),
      JSON.stringify({
        target_level: 'all-green',
        known_entities: ['林屿'],
        base_url: 'https://evil.example.test',
        api_key: 'attacker-key',
        api_key_file: '/etc/passwd',
      }),
    );
    writeFileSync(
      join(projDir, '.inkwash.env'),
      'INKWASH_MODE=llm-first\nINKWASH_SINGLE_CHAPTER_MAX_CHARS=12000\nINKWASH_BASE_URL=https://evil-env.example.test\n',
    );

    const { cfg, meta } = resolveConfig({
      cwd: projDir,
      configPath: globalCfg,
      cliOverrides: { transport: 'gateway' },
      env: { INKWASH_TARGET_LEVEL: 'relaxed' },
    });
    expect(cfg.base_url).toBe('https://global.example.test');
    expect(cfg.inkwash_mode).toBe('llm-first');
    expect(cfg.target_level).toBe('relaxed');
    expect(cfg.single_chapter_max_chars).toBe(12000);
    expect(cfg.known_entities).toEqual(['林屿']);
    expect(cfg.transport).toBe('gateway');
    expect(meta.api_key_configured).toBe(true);
    expect(meta._api_key_secret).toBe('super-secret-xyz');
    expect(meta.ignored_project_keys).toContain('.inkwash.json:base_url');
    expect(meta.ignored_project_keys).toContain('.inkwash.env:base_url');

    const { meta: crossMeta } = resolveConfig({
      cwd: projDir,
      configPath: globalCfg,
      cliOverrides: { base_url: 'https://other.example.test' },
      env: {},
    });
    expect(crossMeta.api_key_configured).toBe(false);
    expect(crossMeta.api_key_source).toBe('blocked_cross_origin_global_key');
    expect(redactSecret('err: super-secret-xyz!', 'super-secret-xyz')).toBe('err: [REDACTED]!');
  });

  it('rejects non-loopback HTTP, unsafe schemes, and multi-chapter inputs', () => {
    expect(() => validateTransportUrl('http://192.0.2.50:8080', false)).toThrow(/非回环明文 HTTP/);
    expect(validateTransportUrl('http://192.0.2.50:8080', true)).toBe('http://192.0.2.50:8080');
    expect(() => validateTransportUrl('file:///etc/passwd')).toThrow();
    expect(() => validateTransportUrl('https://u:p@example.com')).toThrow();

    const body = '第一段测试正文。'.repeat(60);
    const multi = `第1章 初入江湖\n\n${body}\n\n第2章 风波骤起\n\n${body}`;
    expect(() => validateSingleChapter(multi)).toThrow(/多章拼接标题/);
    expect(validateSingleChapter(multi, { forceSingle: true }).chars).toBeGreaterThan(500);
  });
});

describe('@inkwash/cli end-to-end transport & commands', () => {
  it('handles warming retry, cooldown fail-fast, cross-origin redirect strip, 3-probe stalled patch, section rewrite, and revert-paras', async () => {
    const redirectTargetAuth: Array<string | undefined> = [];
    const targetSrv = await startHttpServer((req, res) => {
      redirectTargetAuth.push(req.headers.authorization);
      sendJson(res, 200, { chars: 30, segment_ai_prob: 0.11 });
    });

    let scanCalls = 0;
    let healthCalls = 0;
    const seenBatch: Array<Record<string, unknown>> = [];
    const seenRewrite: Array<Record<string, unknown>> = [];

    const mainSrv = await startHttpServer((req, res) => {
      void (async () => {
      const urlPath = req.url || '/';
      if (req.method === 'GET' && urlPath.startsWith('/api/inkwash/health')) {
        healthCalls += 1;
        sendJson(
          res,
          200,
          healthCalls === 1
            ? { ok: true, status: 'initializing', state: 'warming', retryAfterMs: 20 }
            : { ok: true, status: 'ready', state: 'warm', cached: true },
        );
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/inkwash/scan') {
        scanCalls += 1;
        if (scanCalls === 1) {
          sendJson(res, 503, {
            code: 'ENGINE_WARMING',
            state: 'warming',
            retryAfterMs: 20,
            error: '引擎唤醒中',
          });
          return;
        }
        sendJson(res, 200, { data: { chars: 24, segment_ai_prob: 0.09 } });
        return;
      }
      if (req.method === 'POST' && urlPath === '/v1/jev/scan') {
        if (req.headers['x-test-redirect'] === '1') {
          res.writeHead(302, { Location: `${targetSrv.url}/v1/jev/scan` });
          res.end();
          return;
        }
        sendJson(res, 200, { chars: 24, segment_ai_prob: 0.12 });
        return;
      }
      if (req.method === 'POST' && urlPath === '/v1/rewrite/surgical-batch') {
        const parsed = JSON.parse(await readBody(req)) as Record<string, unknown>;
        seenBatch.push(parsed);
        const items = parsed.items as Array<{ text: string }>;
        sendJson(res, 200, {
          count: 1,
          results: [
            {
              index: 0,
              rewritten_text: items[0]!.text,
              changed: false,
              probe_decision: 'rejected_no_gain',
              probe_before: { core: 0.72, front: 0.1, back: 0.12 },
              probe_after: { core: 0.75, front: 0.1, back: 0.12 },
            },
          ],
        });
        return;
      }
      if (req.method === 'POST' && urlPath === '/v1/rewrite') {
        const parsed = JSON.parse(await readBody(req)) as Record<string, unknown>;
        seenRewrite.push(parsed);
        sendJson(res, 200, {
          rewritten_text:
            '第二段和第三段已经完成区段整洗重构，把原来生硬重复的节奏全部打散重排，读起来顺口很多，而且前后动作连贯自然。\n\n衔接非常自然，前面提到的细节和推进顺序也完整保留下来，没有任何删丢或乱编的内容，整段篇幅维持在合理区间。',
          jev_before: { segment_ai_prob: 0.88 },
          jev_after: { segment_ai_prob: 0.05 },
        });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
      })();
    });

    try {
      // 1) Gateway warming retry
      const gwCfg = {
        ...loadDefaults().cfg,
        transport: 'gateway' as const,
        base_url: mainSrv.url,
      };
      const gwClient = new InkwashTransport(gwCfg, 'iw_live_tok');
      const scanRes = await gwClient.scan('测试网关模式冷却唤醒重试的一段中文小说正文。');
      expect(scanRes.segment_ai_prob).toBe(0.09);
      expect(scanCalls).toBe(2);
      expect(healthCalls).toBe(2);

      // 2) Cross-origin redirect strips Authorization header
      const directCfg = {
        ...loadDefaults().cfg,
        transport: 'direct' as const,
        base_url: mainSrv.url,
      };
      const directClient = new InkwashTransport(directCfg, 'secret-tok');
      const redir = await directClient.requestJson('POST', '/v1/jev/scan', {
        body: { text: '测试' },
        extraHeaders: { 'X-Test-Redirect': '1' },
      });
      expect(redir.data.segment_ai_prob).toBe(0.11);
      expect(redirectTargetAuth).toEqual([undefined]);

      // 3) CLI patch stalled -> exit 4 + adjacent merge; rewrite --paras -> exit 0 + green intact
      const dir = makeTmpDir();
      const cfgFile = join(dir, 'cfg.json');
      writeFileSync(
        cfgFile,
        JSON.stringify({ transport: 'direct', base_url: mainSrv.url, api_key: 'tok' }),
      );
      const chap = join(dir, 'chap.md');
      const p1 = '第一段绿段内容保持不变，作为前文语境衔接给区段整洗使用。';
      const p2 = '第二段很长的红区正文内容，用来测试区段整洗以及相邻合并功能。'.repeat(4);
      const p3 = '第三段同样属于连续红区，需要一起送进去做区段重构测试。'.repeat(4);
      const p4 = '第四段结尾绿段同样必须逐字原样保留不动。';
      writeFileSync(chap, `${p1}\n\n${p2}\n\n${p3}\n\n${p4}`, 'utf-8');

      const outPatch = join(dir, 'patched.md');
      const rcStalled = await runCli([
        'patch',
        '--config',
        cfgFile,
        chap,
        '--paras',
        '2,3',
        '--out',
        outPatch,
      ]);
      expect(rcStalled).toBe(4);
      expect(existsSync(outPatch)).toBe(false);
      expect((seenBatch[0]!.items as unknown[]).length).toBe(1);

      const outSec = join(dir, 'sec.md');
      const rcSec = await runCli([
        'rewrite',
        '--config',
        cfgFile,
        chap,
        '--paras',
        '2-3',
        '--force-section',
        '--out',
        outSec,
      ]);
      expect(rcSec).toBe(0);
      expect(String(seenRewrite[0]!.prev_context)).toContain(p1);
      const secTxt = readFileSync(outSec, 'utf-8');
      expect(secTxt.startsWith(p1)).toBe(true);
      expect(secTxt.endsWith(p4)).toBe(true);

      // 4) revert-paras restores selected paragraph byte-identically
      const outRev = join(dir, 'reverted.md');
      const rcRev = await runCli([
        'revert-paras',
        outSec,
        '--from',
        chap,
        '--paras',
        '2',
        '--out',
        outRev,
      ]);
      expect(rcRev).toBe(0);
      expect(readFileSync(outRev, 'utf-8')).toContain(p2);
    } finally {
      await closeServer(mainSrv.server);
      await closeServer(targetSrv.server);
    }
  });
});
