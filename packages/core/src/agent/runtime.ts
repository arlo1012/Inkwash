import type { LlmMessage, LlmToolCall, LlmUsage } from '../providers/types.js';
import { streamLlmCompletion } from '../providers/client.js';
import {
  AgentToolNameSchema,
  GetArticleStateArgsSchema,
  PatchParagraphsArgsSchema,
  ReplaceArticleArgsSchema,
  RunDeaiPatchArgsSchema,
  RunDeaiRewriteArgsSchema,
  ScanArticleArgsSchema,
  type AgentExecutionMode,
  type AgentToolName,
  type ChatTurn,
  type ToolCallRecord,
} from '../schemas/agent.js';
import type { ProviderProfile } from '../schemas/provider.js';
import type { WorkspaceProject } from '../schemas/vcs.js';
import { getHeadRevision } from '../vcs/dag.js';
import { buildAgentSystemPrompt } from './system-prompt.js';
import { getAgentToolSpecs } from './tools.js';

export interface ToolExecutionOutcome {
  ok: boolean;
  summary: string;
  contentForModel: string;
  createdRevisionId?: string | null;
  error?: string;
}

export interface AgentToolExecutor {
  get_article_state: (args: ReturnType<typeof GetArticleStateArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
  scan_article: (args: ReturnType<typeof ScanArticleArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
  patch_paragraphs: (args: ReturnType<typeof PatchParagraphsArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
  replace_article: (args: ReturnType<typeof ReplaceArticleArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
  run_deai_rewrite: (args: ReturnType<typeof RunDeaiRewriteArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
  run_deai_patch: (args: ReturnType<typeof RunDeaiPatchArgsSchema.parse>) => Promise<ToolExecutionOutcome>;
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
  maxLoopSteps?: number;
  executor: AgentToolExecutor;
  signal?: AbortSignal;
  onTurnUpdate: (turn: ChatTurn) => void;
  requestApproval?: (toolCall: ToolCallRecord) => Promise<ApprovalDecision>;
}

const MUTATING_OR_GPU_TOOLS = new Set<AgentToolName>([
  'patch_paragraphs',
  'replace_article',
  'run_deai_rewrite',
  'run_deai_patch',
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
    case 'replace_article':
      return ReplaceArticleArgsSchema.parse(raw);
    case 'run_deai_rewrite':
      return RunDeaiRewriteArgsSchema.parse(raw);
    case 'run_deai_patch':
      return RunDeaiPatchArgsSchema.parse(raw);
  }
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
 * and executes tools against the local Git document repository and gateway De-AI relay,
 * supports auto-loop (capped by maxLoopSteps) and step-by-step human approval.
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
  const maxSteps = Math.max(1, Math.min(12, options.maxLoopSteps ?? 8));
  let currentExecutionMode: AgentExecutionMode = options.executionMode;

  const turn: ChatTurn = {
    id: `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    role: 'assistant',
    content: '',
    reasoning: '',
    toolCalls: [],
    linkedRevisionIds: [],
    createdAt: new Date().toISOString(),
  };

  const emit = () => {
    onTurnUpdate({
      ...turn,
      toolCalls: turn.toolCalls.map((tc) => ({ ...tc })),
      linkedRevisionIds: [...turn.linkedRevisionIds],
    });
  };
  emit();

  const loopMessages: LlmMessage[] = [
    ...historyToLlmMessages(history),
    { role: 'user', content: userMessage },
  ];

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
    const systemPrompt = buildAgentSystemPrompt({
      policy: project.policy,
      headRevision: head,
      latestScan: head.scanReport,
      knownEntities: project.knownEntities,
    });
    const tools = getAgentToolSpecs(project.policy.deaiMode);

    let stepText = '';
    let stepReasoning = '';
    const stepToolCalls: LlmToolCall[] = [];
    let stepUsage: LlmUsage | undefined;

    if (step > 0 && turn.content && !turn.content.endsWith('\n\n')) {
      turn.content += '\n\n';
    }

    for await (const ev of streamLlmCompletion({
      profile,
      messages: [{ role: 'system', content: systemPrompt }, ...loopMessages],
      tools,
      signal,
    })) {
      if (ev.type === 'text_delta') {
        stepText += ev.delta;
        turn.content += ev.delta;
        emit();
      } else if (ev.type === 'reasoning_delta') {
        stepReasoning += ev.delta;
        turn.reasoning = (turn.reasoning ?? '') + ev.delta;
        emit();
      } else if (ev.type === 'tool_call') {
        stepToolCalls.push(ev.call);
      } else if (ev.type === 'usage') {
        stepUsage = ev.usage;
      }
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
    });

    for (const rawCall of stepToolCalls) {
      if (signal?.aborted) break;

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
      };
      turn.toolCalls.push(record);
      emit();

      // Enforce llm-only mode policy at runtime even if the model ignores system prompt
      const currentMode = getProject().policy.deaiMode;
      if (
        currentMode === 'llm-only' &&
        (toolName === 'run_deai_rewrite' || toolName === 'run_deai_patch')
      ) {
        record.status = 'rejected';
        record.error = '当前为 llm-only（纯 Agent 模式），已拦截云端改写接口调用';
        record.summary = record.error;
        emit();
        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content: record.error + '。请仅使用 patch_paragraphs 自行修改问题段落并复扫。',
        });
        continue;
      }

      let validatedArgs: unknown;
      try {
        validatedArgs = parseAndValidateArgs(toolName, rawCall.argumentsJson);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record.status = 'failed';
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

      if (
        currentExecutionMode === 'step' &&
        MUTATING_OR_GPU_TOOLS.has(toolName) &&
        requestApproval
      ) {
        record.status = 'awaiting_approval';
        emit();
        const decision = await requestApproval({ ...record });
        if (decision.switchToAuto) {
          currentExecutionMode = 'auto';
        }
        if (!decision.approved) {
          record.status = 'rejected';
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

      record.status = 'running';
      emit();
      const t0 = performance.now();

      try {
        let outcome: ToolExecutionOutcome;
        switch (toolName) {
          case 'get_article_state':
            outcome = await executor.get_article_state(
              validatedArgs as ReturnType<typeof GetArticleStateArgsSchema.parse>,
            );
            break;
          case 'scan_article':
            outcome = await executor.scan_article(
              validatedArgs as ReturnType<typeof ScanArticleArgsSchema.parse>,
            );
            break;
          case 'patch_paragraphs':
            outcome = await executor.patch_paragraphs(
              validatedArgs as ReturnType<typeof PatchParagraphsArgsSchema.parse>,
            );
            break;
          case 'replace_article':
            outcome = await executor.replace_article(
              validatedArgs as ReturnType<typeof ReplaceArticleArgsSchema.parse>,
            );
            break;
          case 'run_deai_rewrite':
            outcome = await executor.run_deai_rewrite(
              validatedArgs as ReturnType<typeof RunDeaiRewriteArgsSchema.parse>,
            );
            break;
          case 'run_deai_patch':
            outcome = await executor.run_deai_patch(
              validatedArgs as ReturnType<typeof RunDeaiPatchArgsSchema.parse>,
            );
            break;
        }

        record.durationMs = Math.round(performance.now() - t0);
        record.status = outcome.ok ? 'succeeded' : 'failed';
        record.summary = outcome.summary;
        record.resultJson = outcome.contentForModel;
        record.createdRevisionId = outcome.createdRevisionId ?? null;
        if (outcome.error) record.error = outcome.error;
        if (outcome.createdRevisionId) {
          turn.linkedRevisionIds.push(outcome.createdRevisionId);
        }
        emit();

        loopMessages.push({
          role: 'tool',
          toolCallId: rawCall.id,
          toolName,
          content: outcome.contentForModel,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record.durationMs = Math.round(performance.now() - t0);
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
      turn.content += `\n\n> 已达到单轮最大自动循环步数上限（${maxSteps} 步），已暂停等待你的进一步指示。`;
      emit();
    }
  }

  return turn;
}
