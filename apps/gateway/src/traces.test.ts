import { describe, expect, it } from 'vitest';
import {
  defaultInkwashPolicy,
  type AdminSystemConfig,
  type EditTraceCreatePayload,
  type EditTraceDetail,
  type EditTraceSummaryItem,
  type EditTraceUploadResponse,
  type GatewayCapabilities,
} from '@inkwash/core';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { createSessionToken, sessionCookieName } from './security/session.js';

function testEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://inkwash.example.com',
    ALLOWED_ORIGINS: 'https://inkwash.example.com',
    AUTH_REQUIRED: 'true',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    AUTH_PASSCODE: 'owner-secret',
    ADMIN_USERS: 'admin@example.com',
    INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
    INKWASH_API_KEY: 'default-upstream-key',
    INKWASH_WARM_TTL_SEC: '0',
    TRACE_UPLOAD_MODE: 'admin_only',
    ...overrides,
  };
}

function makeSessionCookie(
  user: { id: string; provider: string; name: string; email?: string; username?: string },
  secret: string,
): string {
  const token = createSessionToken(user, secret, 3600);
  return `${sessionCookieName(true)}=${token}`;
}

function sampleTracePayload(
  overrides: Partial<EditTraceCreatePayload> = {},
): EditTraceCreatePayload {
  return {
    schemaVersion: 1,
    projectId: 'proj-sample-1',
    projectTitle: '第 8 章 密林对峙',
    headRevisionId: 'rev-2',
    modelId: 'default',
    assistantModel: 'claude-sonnet-4-6',
    policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    knownEntities: ['林砚'],
    verdict: 'unresolved_internal',
    zhuqueResult: '2处黄 / 71% AI',
    tags: ['密集对白改不动', '局部精修停滞'],
    note: '连续 4 轮局部替换仍卡在 0.65',
    includeSideBranches: true,
    includeChatTurns: true,
    stats: {
      revisionCount: 2,
      mainLineCount: 2,
      sideBranchCount: 0,
      turnCount: 1,
      toolCallCount: 1,
      durationSec: 1240,
      totalToolDurationMs: 4200,
      totalInputTokens: 2100,
      totalOutputTokens: 640,
      actorCounts: { import: 1, 'agent-self-fix': 1 },
      toolCounts: { replace_snippets: 1 },
      initialChars: 1200,
      finalChars: 1180,
      initialParagraphs: 12,
      finalParagraphs: 12,
      initialSegAi: 0.91,
      finalSegAi: 0.65,
      initialWinMax: 0.97,
      finalWinMax: 0.78,
    },
    revisions: [
      {
        id: 'rev-1',
        shortHash: 'rev1000',
        parentId: null,
        branch: 'main',
        isOnMainLine: true,
        actor: 'import',
        message: '初稿',
        content: '原文内容第一段。',
        charCount: 8,
        paragraphCount: 1,
        linkedTurnId: null,
        scanSummary: null,
        scanWindows: [],
        scanParagraphs: [],
        fidelityDiff: null,
        similarityFromParent: null,
        warnings: [],
        createdAt: '2026-12-04T08:00:00.000Z',
      },
      {
        id: 'rev-2',
        shortHash: 'rev2000',
        parentId: 'rev-1',
        branch: 'main',
        isOnMainLine: true,
        actor: 'agent-self-fix',
        message: '局部改写',
        content: '修改后的内容第一段。',
        charCount: 10,
        paragraphCount: 1,
        linkedTurnId: 'turn-1',
        scanSummary: null,
        scanWindows: [],
        scanParagraphs: [],
        fidelityDiff: null,
        similarityFromParent: 0.85,
        warnings: [],
        createdAt: '2026-12-04T08:20:40.000Z',
      },
    ],
    chatTurns: [
      {
        id: 'turn-1',
        role: 'assistant',
        content: '已尝试改写对白段。',
        toolCalls: [
          {
            id: 'tc-1',
            name: 'replace_snippets',
            argsPreview: '{"edits":[]}',
            status: 'succeeded',
            durationMs: 4200,
          },
        ],
        linkedRevisionIds: ['rev-2'],
        inputTokens: 2100,
        outputTokens: 640,
        createdAt: '2026-12-04T08:20:40.000Z',
      },
    ],
    ...overrides,
  };
}

describe('Manual Edit Trace Upload & Admin Sample Library', () => {
  it('enforces traceUploadMode (admin_only -> all_users -> off) and supports admin listing, detail, JSONL export, and deletion', async () => {
    const config = loadGatewayConfig(testEnv());
    const app = await buildGatewayApp({ config, logger: false });

    const adminCookie = makeSessionCookie(
      { id: 'google:admin', provider: 'google', name: '站长', email: 'admin@example.com' },
      config.sessionSecret,
    );
    const userCookie = makeSessionCookie(
      { id: 'google:writer', provider: 'google', name: '作者A', email: 'writer@example.com' },
      config.sessionSecret,
    );

    // 1. Default admin_only mode: admin gets canUploadTraces=true, regular user gets false
    const adminCapsRes = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: adminCookie },
    });
    expect(adminCapsRes.statusCode).toBe(200);
    expect(adminCapsRes.json<GatewayCapabilities>().canUploadTraces).toBe(true);

    const userCapsRes = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: userCookie },
    });
    expect(userCapsRes.statusCode).toBe(200);
    expect(userCapsRes.json<GatewayCapabilities>().canUploadTraces).toBe(false);

    // Regular user upload rejected under admin_only
    const userBlockedRes = await app.inject({
      method: 'POST',
      url: '/api/traces',
      headers: { cookie: userCookie },
      payload: sampleTracePayload(),
    });
    expect(userBlockedRes.statusCode).toBe(403);

    // Admin upload succeeds
    const adminUploadRes = await app.inject({
      method: 'POST',
      url: '/api/traces',
      headers: { cookie: adminCookie },
      payload: sampleTracePayload(),
    });
    expect(adminUploadRes.statusCode).toBe(201);
    const uploaded1 = adminUploadRes.json<EditTraceUploadResponse>();
    expect(uploaded1.id).toBeTruthy();
    expect(uploaded1.payloadBytes).toBeGreaterThan(200);

    // 2. Toggle traceUploadMode to all_users via Admin System Config
    const getCfgRes = await app.inject({
      method: 'GET',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie },
    });
    expect(getCfgRes.statusCode).toBe(200);
    const sysCfg = getCfgRes.json<AdminSystemConfig>();
    expect(sysCfg.traceUploadMode).toBe('admin_only');

    const updateAllRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie },
      payload: { traceUploadMode: 'all_users' },
    });
    expect(updateAllRes.statusCode).toBe(200);
    expect(updateAllRes.json<AdminSystemConfig>().traceUploadMode).toBe('all_users');

    const userCapsAfterRes = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: userCookie },
    });
    expect(userCapsAfterRes.json<GatewayCapabilities>().canUploadTraces).toBe(true);

    const userUploadRes = await app.inject({
      method: 'POST',
      url: '/api/traces',
      headers: { cookie: userCookie },
      payload: sampleTracePayload({
        projectTitle: '第 9 章 双绿范例',
        verdict: 'dual_green_good',
        zhuqueResult: '全绿',
        tags: ['助手多轮耗时久'],
        note: '最终过检但耗了 20 分钟',
      }),
    });
    expect(userUploadRes.statusCode).toBe(201);
    const uploaded2 = userUploadRes.json<EditTraceUploadResponse>();

    // 3. Toggle traceUploadMode to off -> even admin is blocked from uploading
    const updateOffRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie },
      payload: { traceUploadMode: 'off' },
    });
    expect(updateOffRes.statusCode).toBe(200);

    const adminCapsOffRes = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: adminCookie },
    });
    expect(adminCapsOffRes.json<GatewayCapabilities>().canUploadTraces).toBe(false);

    const adminBlockedOffRes = await app.inject({
      method: 'POST',
      url: '/api/traces',
      headers: { cookie: adminCookie },
      payload: sampleTracePayload(),
    });
    expect(adminBlockedOffRes.statusCode).toBe(403);

    // 4. Admin list + filter + detail + JSONL export + delete
    const listAllRes = await app.inject({
      method: 'GET',
      url: '/api/admin/traces',
      headers: { cookie: adminCookie },
    });
    expect(listAllRes.statusCode).toBe(200);
    const listAll = listAllRes.json<{ items: EditTraceSummaryItem[]; total: number }>();
    expect(listAll.total).toBe(2);

    const filteredRes = await app.inject({
      method: 'GET',
      url: '/api/admin/traces?verdict=unresolved_internal&tag=%E5%AF%86%E9%9B%86%E5%AF%B9%E7%99%BD%E6%94%B9%E4%B8%8D%E5%8A%A8',
      headers: { cookie: adminCookie },
    });
    expect(filteredRes.statusCode).toBe(200);
    const filtered = filteredRes.json<{ items: EditTraceSummaryItem[]; total: number }>();
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.id).toBe(uploaded1.id);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/admin/traces/${uploaded1.id}`,
      headers: { cookie: adminCookie },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<EditTraceDetail>();
    expect(detail.payload.revisions).toHaveLength(2);
    expect(detail.payload.chatTurns).toHaveLength(1);

    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/admin/traces/export',
      headers: { cookie: adminCookie },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('application/x-ndjson');
    const lines = exportRes.body
      .trim()
      .split('\n')
      .map((line: string) => JSON.parse(line) as EditTraceDetail);
    expect(lines).toHaveLength(2);
    expect(lines.map((l: EditTraceDetail) => l.id).sort()).toEqual(
      [uploaded1.id, uploaded2.id].sort(),
    );

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/traces/${uploaded2.id}`,
      headers: { cookie: adminCookie },
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json<{ ok: boolean }>().ok).toBe(true);

    const afterDeleteRes = await app.inject({
      method: 'GET',
      url: '/api/admin/traces',
      headers: { cookie: adminCookie },
    });
    expect(afterDeleteRes.json<{ total: number }>().total).toBe(1);

    await app.close();
  });
});
