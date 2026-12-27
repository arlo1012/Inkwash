import {
  ProviderError,
  type LlmMessage,
  type LlmProviderContent,
  type LlmToolCall,
  type LlmUsage,
} from '../providers/types.js';
import { streamLlmCompletion } from '../providers/client.js';
import {
  AgentToolNameSchema,
  GetArticleStateArgsSchema,
  PatchParagraphsArgsSchema,
  ReplaceArticleArgsSchema,
  ReplaceSnippetsArgsSchema,
  RevertParagraphsArgsSchema,
  RunInkwashPatchArgsSchema,
  RunInkwashRewriteArgsSchema,
  ScanArticleArgsSchema,
  type AgentExecutionMode,
  type AgentToolName,
  type ChatTurn,
  type ChatTurnPart,
  type ToolCallRecord,
} from '../schemas/agent.js';
import type { ProviderProfile } from '../schemas/provider.js';
import type { WorkspaceProject } from '../schemas/vcs.js';
import {
  parseParagraphs,
  remapParagraphNumbersAfterDiff,
  resolveSnippetEditLocations,
} from '../inkwash/paragraphs.js';
import { formatParagraphRanges, mergeParagraphNumbers } from '../inkwash/routing.js';
import { getHeadRevision } from '../vcs/dag.js';
import { buildAgentDynamicStateMessage, buildAgentSystemPrompt } from './system-prompt.js';
import { getAgentToolSpecs } from './tools.js';

export interface ToolExecutionOutcome {
  ok: boolean;
  summary: string;
  contentForModel: string;
  createdRevisionId?: string | null;
  error?: string;
}

export interface AgentToolContext {
  /** All tool calls returned by one completion share this paragraph-number baseline. */
  stepBaseRevisionId: string;
  scope: { allowedParagraphs: number[]; baseRevisionId: string } | null;
}

export interface AgentToolExecutor {
  get_article_state: (
    args: ReturnType<typeof GetArticleStateArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  scan_article: (
    args: ReturnType<typeof ScanArticleArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  patch_paragraphs: (
    args: ReturnType<typeof PatchParagraphsArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  replace_snippets: (
    args: ReturnType<typeof ReplaceSnippetsArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  revert_paragraphs: (
    args: ReturnType<typeof RevertParagraphsArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  replace_article: (
    args: ReturnType<typeof ReplaceArticleArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  run_inkwash_rewrite: (
    args: ReturnType<typeof RunInkwashRewriteArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
  run_inkwash_patch: (
    args: ReturnType<typeof RunInkwashPatchArgsSchema.parse>,
    ctx: AgentToolContext,
  ) => Promise<ToolExecutionOutcome>;
}

export interface ApprovalDecision {
  approved: boolean;
  userNote?: string;
  switchToAuto?: boolean;
}

export interface AgentRunOptions {
  profile: ProviderProfile;
  getProject: () => WorkspaceProject;
  history: ChatTurn[];
  userMessage: string;
  executionMode: AgentExecutionMode;
  getExecutionMode?: () => AgentExecutionMode;
  scope?: AgentToolContext['scope'];
  /** Upper bound on model steps for this turn; 0 or omitted lets the model run until it stops calling tools. */
  maxLoopSteps?: number;
  executor: AgentToolExecutor;
  signal?: AbortSignal;
  onTurnUpdate: (turn: ChatTurn) => void;
  requestApproval?: (toolCall: ToolCallRecord) => Promise<ApprovalDecision>;
}

const MUTATING_OR_GPU_TOOLS = new Set<AgentToolName>([
  'patch_paragraphs',
  'replace_snippets',
  'revert_paragraphs',
  'replace_article',
  'run_inkwash_rewrite',
  'run_inkwash_patch',
]);

function parseAndValidateArgs(name: AgentToolName, rawJson: string): unknown {
  let raw: unknown;
  try {
    raw = rawJson.trim() ? JSON.parse(rawJson) : {};
  } catch {
    throw new Error(`工具 ${name} 参数不是合法 JSON：${rawJson.slice(0, 120)}`);
  }

  switch (name) {
    case 'get_article_state':
      return GetArticleStateArgsSchema.parse(raw);
    case 'scan_article':
      return ScanArticleArgsSchema.parse(raw);
    case 'patch_paragraphs':
      return PatchParagraphsArgsSchema.parse(raw);
    case 'replace_snippets':
      return ReplaceSnippetsArgsSchema.parse(raw);
    case 'revert_paragraphs':
      return RevertParagraphsArgsSchema.parse(raw);
    case 'replace_article':
      return ReplaceArticleArgsSchema.parse(raw);
    case 'run_inkwash_rewrite':
      return RunInkwashRewriteArgsSchema.parse(raw);
    case 'run_inkwash_patch':
      return RunInkwashPatchArgsSchema.parse(raw);
  }
}

/**
 * Remaps a turn's allowed paragraph scope from `scope.baseRevisionId` onto the project's current
 * HEAD revision (walking intermediate revisions along the parent chain when available) so paragraph
 * splits/merges never cause selected ranges to drift onto adjacent unselected paragraphs.
 */
export function resolveScopeToHead(
  project: WorkspaceProject,
  scope: AgentToolContext['scope'],
): AgentToolContext['scope'] {
  if (!scope) return null;
  const head = getHeadRevision(project);
  if (scope.baseRevisionId === head.id) return scope;
  const baseRev = project.revisions[scope.baseRevisionId];
  if (!baseRev) return scope;

  // Walk parent chain from head back to baseRevisionId so multi-step edits remap hop-by-hop.
  const chain: Array<{ id: string; content: string }> = [];
  const visited = new Set<string>();
  let cur: typeof head | undefined = head;
  let reachedBase = false;
  for (let depth = 0; depth < 32 && cur; depth += 1) {
    if (visited.has(cur.id)) break;
    visited.add(cur.id);
    chain.push({ id: cur.id, content: cur.content });
    if (cur.id === scope.baseRevisionId) {
      reachedBase = true;
      break;
    }
    cur = cur.parentId ? project.revisions[cur.parentId] : undefined;
  }

  let allowed = [...scope.allowedParagraphs];
  if (reachedBase && chain.length >= 2) {
    chain.reverse();
    let prevTexts = parseParagraphs(chain[0]!.content).map((p) => p.text);
    for (let i = 1; i < chain.length; i += 1) {
      const nextTexts = parseParagraphs(chain[i]!.content).map((p) => p.text);
      allowed = remapParagraphNumbersAfterDiff(prevTexts, nextTexts, allowed);
      prevTexts = nextTexts;
    }
  } else {
    const baseTexts = parseParagraphs(baseRev.content).map((p) => p.text);
    const headTexts = parseParagraphs(head.content).map((p) => p.text);
    allowed = remapParagraphNumbersAfterDiff(baseTexts, headTexts, allowed);
  }

  return {
    allowedParagraphs: allowed,
    baseRevisionId: head.id,
  };
}

function scopeRejection(
  name: AgentToolName,
  args: unknown,
  scope: AgentToolContext['scope'],
  headContent: string,
): string | null {
  if (!scope) return null;
  const allowed = new Set(scope.allowedParagraphs);
  const allowedLabel = scope.allowedParagraphs.length
    ? formatParagraphRanges(mergeParagraphNumbers(scope.allowedParagraphs))
    : '（无可用选区段落）';

  if (name === 'replace_article') {
    return '本轮仅允许修改所选段落，已拒绝全文修改。请使用 replace_snippets、patch_paragraphs 或 run_inkwash_patch。';
  }
  if (name === 'run_inkwash_rewrite') {
    const rwArgs = args as ReturnType<typeof RunInkwashRewriteArgsSchema.parse>;
    if (!rwArgs.range) {
      return `本轮仅允许修改所选段落（当前有效选区：${allowedLabel}），已拒绝整章改写。如需深度重洗所选连续区段，请传入 range 参数或改用 run_inkwash_patch。`;
    }
    const to = rwArgs.range.to ?? rwArgs.range.from;
    if (to - rwArgs.range.from + 1 > allowed.size) {
      return `区段整洗请求超出本轮允许修改的所选段落（当前有效选区：${allowedLabel}），已拒绝执行。`;
    }
    for (let paragraph = rwArgs.range.from; paragraph <= to; paragraph += 1) {
      if (!allowed.has(paragraph)) {
        return `第 ${paragraph} 段不在本轮允许修改的选区内（当前有效选区：${allowedLabel}），已拒绝执行。请只修改所选段落。`;
      }
    }
    return null;
  }
  if (name === 'replace_snippets') {
    const snipArgs = args as ReturnType<typeof ReplaceSnippetsArgsSchema.parse>;
    const resolved = resolveSnippetEditLocations(headContent, snipArgs.edits, {
      allowedParagraphs: scope.allowedParagraphs,
    });
    if (resolved.ok) {
      return null;
    }
    const outOfScopeFailure = resolved.failures.find(
      (f) => f.outOfScope || !allowed.has(f.hintParagraph),
    );
    if (outOfScopeFailure) {
      return `第 ${outOfScopeFailure.hintParagraph} 段不在本轮允许修改的选区内（当前有效选区：${allowedLabel}），已拒绝执行。请只修改所选段落。`;
    }
    // In-scope mismatch (e.g. typo in oldText): let the tool execute so it returns rich per-edit candidate hints.
    return null;
  }
  const ranges: Array<{ from: number; to?: number }> =
    name === 'patch_paragraphs'
      ? (args as ReturnType<typeof PatchParagraphsArgsSchema.parse>).patches
      : name === 'revert_paragraphs'
        ? (args as ReturnType<typeof RevertParagraphsArgsSchema.parse>).paragraphs.map((p) => ({
            from: p,
            to: p,
          }))
        : name === 'run_inkwash_patch'
          ? (args as ReturnType<typeof RunInkwashPatchArgsSchema.parse>).segments
          : [];
  for (const range of ranges) {
    const to = range.to ?? range.from;
    // Bound the membership walk even if the model supplies very large paragraph numbers.
    if (to - range.from + 1 > allowed.size) {
      return `工具请求超出本轮允许修改的所选段落（当前有效选区：${allowedLabel}），已拒绝执行。请重新读取并只修改选区。`;
    }
    for (let paragraph = range.from; paragraph <= to; paragraph += 1) {
      if (!allowed.has(paragraph)) {
        return `第 ${paragraph} 段不在本轮允许修改的选区内（当前有效选区：${allowedLabel}），已拒绝执行。请只修改所选段落。`;
      }
    }
  }
  return null;
}

interface ToolFoldMeta {
  tool: 'get_article_state' | 'scan_article';
  source?: 'current' | 'pre_engine';
  paragraphCount: number;
  summary: string;
}

const MAX_UNFOLDED_ARTICLE_READS = 3;
const MAX_UNFOLDED_SCANS = 1;
const MAX_ENGINE_AUTO_SELF_FIX_CALLS = 2;

function buildOutboundLoopMessages(
  loopMessages: readonly LlmMessage[],
  foldMetaByIndex: ReadonlyMap<number, ToolFoldMeta>,
  currentParagraphCount: number,
  dynamicStateBlock: string,
): LlmMessage[] {
  const readIndices: number[] = [];
  const scanIndices: number[] = [];
  for (const [idx, meta] of foldMetaByIndex.entries()) {
    if (meta.tool === 'get_article_state') readIndices.push(idx);
    else if (meta.tool === 'scan_article') scanIndices.push(idx);
  }
  readIndices.sort((a, b) => a - b);
  scanIndices.sort((a, b) => a - b);
  const keptReadIndices = new Set(readIndices.slice(-MAX_UNFOLDED_ARTICLE_READS));
  const keptScanIndices = new Set(scanIndices.slice(-MAX_UNFOLDED_SCANS));

  const outbound = loopMessages.map((msg, idx) => {
    const meta = foldMetaByIndex.get(idx);
    if (!meta || msg.role !== 'tool' || msg.content.length <= 240) {
      return msg;
    }
    if (meta.tool === 'get_article_state') {
      if (meta.source !== 'pre_engine' && meta.paragraphCount !== currentParagraphCount) {
        return {
          ...msg,
          content: `[已折叠：旧版本（共 ${meta.paragraphCount} 段）的 ${meta.summary}；当前正文已变为 ${currentParagraphCount} 段，旧段号已作废。如需按需核对改前原稿，请调用 get_article_state(source="pre_engine", queries=[...])。]`,
        };
      }
      if (!keptReadIndices.has(idx)) {
        return {
          ...msg,
          content: `[已折叠：历史读取（${meta.summary}）；为避免上下文膨胀已省略正文，如需复查请按需调用 get_article_state。]`,
        };
      }
    } else if (meta.tool === 'scan_article' && !keptScanIndices.has(idx)) {
      return {
        ...msg,
        content: `[已折叠：历史体检回执（${meta.summary}）；请以最新一次体检结果和 workspace_state 为准。]`,
      };
    }
    return msg;
  });

  if (outbound.length > 0 && dynamicStateBlock) {
    const lastIdx = outbound.length - 1;
    const lastMsg = outbound[lastIdx]!;
    outbound[lastIdx] = {
      ...lastMsg,
      content: lastMsg.content ? `${lastMsg.content}\n\n${dynamicStateBlock}` : dynamicStateBlock,
    };
  }
  return outbound;
}

function fingerprintText(text: string): string {
  // Fast deterministic FNV-1a 32-bit hash + length for same-turn duplicate rewrite detection.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

function historyToLlmMessages(history: ChatTurn[]): LlmMessage[] {
  const out: LlmMessage[] = [];
  for (const turn of history.slice(-16)) {
    if (turn.role === 'user') {
      out.push({ role: 'user', content: turn.content });
    } else if (turn.role === 'assistant') {
      if (turn.content || turn.toolCalls.length > 0) {
        const summaries = turn.toolCalls
          .filter((tc) => tc.summary)
          .map((tc) => `[${tc.name}: ${tc.summary}]`)
          .join('\n');
        out.push({
          role: 'assistant',
          content: [turn.content, summaries].filter(Boolean).join('\n'),
        });
      }
    }
  }
  return out;
}

/**
 * Multi-step frontend AI-Agent runtime: streams assistant output + reasoning, validates
 * and executes tools against the local Git document repository and gateway Inkwash relay,
 * supports auto-loop (optionally capped by maxLoopSteps; 0 = uncapped) and step-by-step human approval.
 */
export async function runAgentTurn(options: AgentRunOptions): Promise<ChatTurn> {
  const {
    profile,
    getProject,
    history,
    userMessage,
    executor,
    signal,
    onTurnUpdate,
    requestApproval,
  } = options;
  // 0 / undefined / non-finite → no step cap: the model decides when it is done (the user can stop).
  const requestedSteps = options.maxLoopSteps ?? 0;
  const maxSteps =
    Number.isFinite(requestedSteps) && requestedSteps > 0
      ? Math.floor(requestedSteps)
      : Number.POSITIVE_INFINITY;
  let currentExecutionMode: AgentExecutionMode = options.executionMode;
  let scope = options.scope
    ? { ...options.scope, allowedParagraphs: [...options.scope.allowedParagraphs] }
    : null;

  const turn: ChatTurn = {
    id: `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    role: 'assistant',
    content: '',
    reasoning: '',
    parts: [],
    toolCalls: [],
    linkedRevisionIds: [],
    createdAt: new Date().toISOString(),
  };

  const parts: ChatTurnPart[] = turn.parts!;

  const emit = () => {
    onTurnUpdate({
      ...turn,
      parts: parts.map((p) => ({ ...p })),
      toolCalls: turn.toolCalls.map((tc) => ({ ...tc })),
      linkedRevisionIds: [...turn.linkedRevisionIds],
    });
  };
  emit();

  const loopMessages: LlmMessage[] = [
    ...historyToLlmMessages(history),
    { role: 'user', content: userMessage },
  ];
  const foldMetaByIndex = new Map<number, ToolFoldMeta>();
  let fullChapterRewriteCount = 0;
  let engineAutoSelfFixCount = 0;
  const executedRewriteKeys = new Set<string>();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (let step = 0; step < maxSteps; step += 1) {
    if (signal?.aborted) {
      turn.error = '已手动中止本轮执行';
      emit();
      return turn;
    }

    const project = getProject();
    const head = getHeadRevision(project);
    scope = resolveScopeToHead(project, scope);
    const toolContext: AgentToolContext = { stepBaseRevisionId: head.id, scope };
    const systemPrompt = buildAgentSystemPrompt({
      policy: project.policy,
      headRevision: head,
      latestScan: head.scanReport,
      knownEntities: project.knownEntities,
      includeDynamicState: false,
    });
    const scopeLabel = scope
      ? scope.allowedParagraphs.length
        ? formatParagraphRanges(mergeParagraphNumbers(scope.allowedParagraphs))
        : '（无剩余选区段落）'
      : null;
    const dynamicStateBlock = buildAgentDynamicStateMessage({
      headRevision: head,
      latestScan: head.scanReport,
      scopeLabel,
      policy: project.policy,
      knownEntities: project.knownEntities,
    });
    const outboundMessages = buildOutboundLoopMessages(
      loopMessages,
      foldMetaByIndex,
      head.paragraphCount,
      dynamicStateBlock,
    );
    const tools = getAgentToolSpecs(project.policy.inkwashMode);

    let stepText = '';
    let stepReasoning = '';
    let stepReasoningPart: Extract<ChatTurnPart, { type: 'reasoning' }> | null = null;
    let stepTextPart: Extract<ChatTurnPart, { type: 'text' }> | null = null;
    let stepReasoningSeq = 0;
    let stepTextSeq = 0;
    const stepToolCalls: LlmToolCall[] = [];
    let stepUsage: LlmUsage | undefined;
    let providerContent: LlmProviderContent | undefined;
    let completed = false;

    const closeOpenReasoning = () => {
      if (stepReasoningPart && stepReasoningPart.completedAt === undefined) {
        stepReasoningPart.completedAt = Date.now();
      }
    };

    for await (const ev of streamLlmCompletion({
      profile,
      messages: [{ role: 'system', content: systemPrompt }, ...outboundMessages],
      tools,
      signal,
    })) {
      if (ev.type === 'text_delta') {
        if (!ev.delta) continue;
        closeOpenReasoning();
        if (stepText.length === 0 && turn.content && !turn.content.endsWith('\n\n')) {
          turn.content += '\n\n';
        }
        stepText += ev.delta;
        turn.content += ev.delta;
        if (stepTextPart && parts.at(-1) === stepTextPart) {
          stepTextPart.text += ev.delta;
        } else {
          stepTextPart = {
            type: 'text',
            id: `t_${step}_${stepTextSeq++}`,
            text: ev.delta,
          };
          parts.push(stepTextPart);
        }
        emit();
      } else if (ev.type === 'reasoning_delta') {
        if (!ev.delta) continue;
        if (stepReasoning.length === 0 && turn.reasoning && !turn.reasoning.endsWith('\n\n')) {
          turn.reasoning += '\n\n';
        }
        stepReasoning += ev.delta;
        turn.reasoning = (turn.reasoning ?? '') + ev.delta;
        if (stepReasoningPart && parts.at(-1) === stepReasoningPart) {
          stepReasoningPart.text += ev.delta;
        } else {
          stepReasoningPart = {
            type: 'reasoning',
            id: `r_${step}_${stepReasoningSeq++}`,
            text: ev.delta,
            startedAt: Date.now(),
          };
          parts.push(stepReasoningPart);
        }
        emit();
      } else if (ev.type === 'tool_call') {
        closeOpenReasoning();
        stepToolCalls.push(ev.call);
      } else if (ev.type === 'usage') {
        stepUsage = ev.usage;
      } else if (ev.type === 'provider_content') {
        providerContent = ev.content;
      } else if (ev.type === 'done') {
        completed = true;
      }
    }

    if (stepReasoningPart && stepReasoningPart.completedAt === undefined) {
      stepReasoningPart.completedAt = Date.now();
      emit();
    }

    if (!completed) {
      throw new ProviderError('模型流未完整结束，已停止执行本步工具。', 'INVALID_RESPONSE');
    }

    if (stepUsage) {
      totalInputTokens += stepUsage.inputTokens ?? 0;
      totalOutputTokens += stepUsage.outputTokens ?? 0;
      turn.usage = { inputTokens: totalInputTokens, outputTokens: totalOutputTokens };
      emit();
    }

    if (stepToolCalls.length === 0) {
      break;
    }

    loopMessages.push({
      role: 'assistant',
      content: stepText,
      reasoning: stepReasoning || undefined,
      toolCalls: stepToolCalls,
      ...(providerContent ? { providerContent } : {}),
    });

    for (const rawCall of stepToolCalls) {
      if (signal?.aborted) {
        turn.error = '已手动中止本轮执行';
        emit();
        return turn;
      }

      const parsedName = AgentToolNameSchema.safeParse(rawCall.name);
      if (!parsedName.success) {
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName: rawCall.name,
          content: `未知工具：${rawCall.name}。请仅使用已注册工具。`,
        });
        continue;
      }

      const toolName = parsedName.data;
      const record: ToolCallRecord = {
        id: rawCall.id,
        name: toolName,
        argsJson: rawCall.argumentsJson,
        status: 'pending',
        startedAt: Date.now(),
      };
      turn.toolCalls.push(record);
      parts.push({ type: 'tool-call', toolCallId: record.id });
      emit();

      // Enforce llm-only mode policy at runtime even if the model ignores system prompt
      const currentMode = getProject().policy.inkwashMode;
      if (
        currentMode === 'llm-only' &&
        (toolName === 'run_inkwash_rewrite' || toolName === 'run_inkwash_patch')
      ) {
        record.status = 'rejected';
        record.completedAt = Date.now();
        record.error = '当前为 llm-only（纯 Agent 模式），已拦截云端改写接口调用';
        record.summary = record.error;
        emit();
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content:
            record.error +
            '。请仅使用 replace_snippets 或 patch_paragraphs 自行修改问题段落并复扫。',
        });
        continue;
      }

      let validatedArgs: unknown;
      try {
        validatedArgs = parseAndValidateArgs(toolName, rawCall.argumentsJson);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record.status = 'failed';
        record.completedAt = Date.now();
        record.error = `参数校验失败：${msg}`;
        record.summary = record.error;
        emit();
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content: record.error,
        });
        continue;
      }

      const liveHeadBeforeTool = getHeadRevision(getProject());
      const scopeError = scopeRejection(toolName, validatedArgs, scope, liveHeadBeforeTool.content);
      if (scopeError) {
        record.status = 'rejected';
        record.completedAt = Date.now();
        record.error = scopeError;
        record.summary = scopeError;
        emit();
        loopMessages.push({ role: 'tool', toolCallId: rawCall.id, toolName, content: scopeError });
        continue;
      }

      // P0 anti-spin guard: in engine-auto mode, prevent repeated hand-rewriting (self-fix) loops
      // on stubborn windows; force widening to section engine rewrite or reporting to the user.
      if (toolName === 'patch_paragraphs' && currentMode === 'engine-auto') {
        const patchArgs = validatedArgs as ReturnType<typeof PatchParagraphsArgsSchema.parse>;
        if (
          patchArgs.kind === 'self-fix' &&
          engineAutoSelfFixCount >= MAX_ENGINE_AUTO_SELF_FIX_CALLS
        ) {
          const msg =
            `当前为 engine-auto（引擎主刀）模式，本轮已执行 ${engineAutoSelfFixCount} 次助手自改（patch_paragraphs self-fix），已触发防空转止损。` +
            '请勿继续反复手写顽固红窗：如需深洗请改用 run_inkwash_rewrite(range=...) 重构 450–1200 字连续区段；若主指标已达标或仅余保真核查，请直接收口向用户汇报。';
          record.status = 'rejected';
          record.completedAt = Date.now();
          record.error = msg;
          record.summary = 'engine-auto 自改防空转熔断';
          emit();
          loopMessages.push({ role: 'tool', toolCallId: rawCall.id, toolName, content: msg });
          continue;
        }
      }

      // Anti-lottery guard for run_inkwash_rewrite: max 1 full-chapter rewrite per turn and
      // never re-run rewrite on the exact same unchanged range + text within one turn.
      let pendingRewriteKey: string | null = null;
      let isUnscopedFullRewrite = false;
      if (toolName === 'run_inkwash_rewrite') {
        const rwArgs = validatedArgs as ReturnType<typeof RunInkwashRewriteArgsSchema.parse>;
        isUnscopedFullRewrite = !rwArgs.range;
        if (isUnscopedFullRewrite && fullChapterRewriteCount >= 1) {
          const msg =
            '本轮对话已执行过 1 次整章精修，已阻止重复整章重洗。如需进一步处理残余热点，请使用局部精修 run_inkwash_patch 或区段整洗 run_inkwash_rewrite(range=...)，或交由用户确认。';
          record.status = 'rejected';
          record.completedAt = Date.now();
          record.error = msg;
          record.summary = '单轮整章精修已达上限';
          emit();
          loopMessages.push({ role: 'tool', toolCallId: rawCall.id, toolName, content: msg });
          continue;
        }
        const liveBlocks = parseParagraphs(liveHeadBeforeTool.content);
        const rangeKey = rwArgs.range
          ? `${rwArgs.range.from}:${rwArgs.range.to ?? rwArgs.range.from}`
          : 'full';
        const targetSlice = rwArgs.range
          ? liveBlocks
              .slice(rwArgs.range.from - 1, rwArgs.range.to ?? rwArgs.range.from)
              .map((b) => b.text)
              .join('\n\n')
          : liveHeadBeforeTool.content;
        pendingRewriteKey = `${rangeKey}:${fingerprintText(targetSlice)}`;
        if (executedRewriteKeys.has(pendingRewriteKey)) {
          const msg =
            '本轮已对完全相同的区间与正文执行过一次引擎改写，为防止反复抽奖浪费算力已拦截。请结合当前结果/候选版本汇报，或改换策略后再试。';
          record.status = 'rejected';
          record.completedAt = Date.now();
          record.error = msg;
          record.summary = '重复相同区间改写已拦截';
          emit();
          loopMessages.push({ role: 'tool', toolCallId: rawCall.id, toolName, content: msg });
          continue;
        }
      }

      currentExecutionMode = options.getExecutionMode?.() ?? currentExecutionMode;
      if (currentExecutionMode === 'step' && MUTATING_OR_GPU_TOOLS.has(toolName)) {
        if (!requestApproval) {
          record.status = 'rejected';
          record.completedAt = Date.now();
          record.summary = '当前为步进模式，但未提供审批处理器，已拒绝执行修改。';
          emit();
          loopMessages.push({
            role: 'tool',
            toolCallId: rawCall.id,
            toolName,
            content: record.summary,
          });
          continue;
        }
        record.status = 'awaiting_approval';
        emit();
        const decision = await requestApproval({ ...record });
        if (decision.switchToAuto) {
          currentExecutionMode = 'auto';
        }
        if (!decision.approved) {
          record.status = 'rejected';
          record.completedAt = Date.now();
          record.summary = decision.userNote
            ? `用户驳回并补充意见：${decision.userNote}`
            : '用户驳回了本次操作';
          emit();
          loopMessages.push({
            role: 'tool',
            toolCallId: rawCall.id,
            toolName,
            content: record.summary,
          });
          continue;
        }
      }

      if (signal?.aborted) {
        record.status = 'rejected';
        record.completedAt = Date.now();
        record.summary = '已手动中止本轮执行';
        turn.error = record.summary;
        emit();
        return turn;
      }

      record.status = 'running';
      record.startedAt = Date.now();
      emit();
      const t0 = performance.now();

      try {
        let outcome: ToolExecutionOutcome;
        switch (toolName) {
          case 'get_article_state':
            outcome = await executor.get_article_state(
              validatedArgs as ReturnType<typeof GetArticleStateArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'scan_article':
            outcome = await executor.scan_article(
              validatedArgs as ReturnType<typeof ScanArticleArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'patch_paragraphs':
            outcome = await executor.patch_paragraphs(
              validatedArgs as ReturnType<typeof PatchParagraphsArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'replace_snippets':
            outcome = await executor.replace_snippets(
              validatedArgs as ReturnType<typeof ReplaceSnippetsArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'revert_paragraphs':
            outcome = await executor.revert_paragraphs(
              validatedArgs as ReturnType<typeof RevertParagraphsArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'replace_article':
            outcome = await executor.replace_article(
              validatedArgs as ReturnType<typeof ReplaceArticleArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'run_inkwash_rewrite':
            outcome = await executor.run_inkwash_rewrite(
              validatedArgs as ReturnType<typeof RunInkwashRewriteArgsSchema.parse>,
              toolContext,
            );
            break;
          case 'run_inkwash_patch':
            outcome = await executor.run_inkwash_patch(
              validatedArgs as ReturnType<typeof RunInkwashPatchArgsSchema.parse>,
              toolContext,
            );
            break;
        }

        record.durationMs = Math.round(performance.now() - t0);
        record.completedAt = Date.now();
        record.status = outcome.ok ? 'succeeded' : 'failed';
        record.summary = outcome.summary;
        record.resultJson = outcome.contentForModel;
        record.createdRevisionId = outcome.createdRevisionId ?? null;
        if (outcome.error) record.error = outcome.error;
        if (outcome.createdRevisionId) {
          turn.linkedRevisionIds.push(outcome.createdRevisionId);
        }
        if (toolName === 'run_inkwash_rewrite' && pendingRewriteKey) {
          if (outcome.ok || outcome.createdRevisionId) {
            executedRewriteKeys.add(pendingRewriteKey);
            if (isUnscopedFullRewrite) {
              fullChapterRewriteCount += 1;
            }
          }
        }
        if (toolName === 'patch_paragraphs' && currentMode === 'engine-auto') {
          const patchArgs = validatedArgs as ReturnType<typeof PatchParagraphsArgsSchema.parse>;
          if (patchArgs.kind === 'self-fix' && (outcome.ok || outcome.createdRevisionId)) {
            engineAutoSelfFixCount += 1;
          }
        }
        emit();

        const pushedIdx = loopMessages.length;
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content: outcome.contentForModel,
        });
        if (toolName === 'get_article_state' && outcome.ok) {
          const readArgs = validatedArgs as ReturnType<typeof GetArticleStateArgsSchema.parse>;
          foldMetaByIndex.set(pushedIdx, {
            tool: 'get_article_state',
            source: readArgs.source,
            paragraphCount: liveHeadBeforeTool.paragraphCount,
            summary: outcome.summary,
          });
        } else if (toolName === 'scan_article' && outcome.ok) {
          foldMetaByIndex.set(pushedIdx, {
            tool: 'scan_article',
            paragraphCount: liveHeadBeforeTool.paragraphCount,
            summary: outcome.summary,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record.durationMs = Math.round(performance.now() - t0);
        record.completedAt = Date.now();
        record.status = 'failed';
        record.error = msg;
        record.summary = `执行失败：${msg}`;
        emit();
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content: `工具执行失败：${msg}`,
        });
      }
    }

    if (step === maxSteps - 1) {
      const limitNotice = `> 已达到单轮最大自动循环步数上限（${maxSteps} 步），已暂停等待你的进一步指示。`;
      turn.content += turn.content ? `\n\n${limitNotice}` : limitNotice;
      parts.push({ type: 'text', id: `t_limit_${step}`, text: limitNotice });
      emit();
    }
  }

  return turn;
}
