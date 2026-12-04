import type { RefObject } from 'react';
import type {
  AgentExecutionMode,
  ChatTurn,
  ProviderProfile,
  ScanReport,
  WorkspaceProject,
} from '@inkwash/core';
import type { EnginePatchSegment, InkwashActionResult } from '../useInkwashActions';

/** Per-step tool context provided by the core runtime. */
export interface ToolCtx {
  stepBaseRevisionId?: string;
  scope?: { allowedParagraphs: number[]; baseRevisionId: string } | null;
}

export interface AgentSendOptions {
  /** Paragraph numbers (on the current head) the request is scoped to. */
  contextNums?: number[];
  /** Extra per-paragraph notes to include as context. */
  contextNotes?: string[];
  /** History to continue from instead of the full thread (edit / regenerate). */
  baseTurns?: ChatTurn[];
}

export interface UseAgentLoopParams {
  projectRef: RefObject<WorkspaceProject | null>;
  turnsRef: RefObject<ChatTurn[]>;
  /** Conversation the next message belongs to; a run keeps writing there even if the user switches. */
  activeThreadIdRef: RefObject<string>;
  profiles: ProviderProfile[];
  activeProfileId: string;
  executionMode: AgentExecutionMode;
  executionModeRef: RefObject<AgentExecutionMode>;
  maxLoopSteps: number;
  persistProject: (next: WorkspaceProject) => Promise<boolean>;
  mutateDocument?: (
    docId: string,
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  persistTurns: (
    docKey: string,
    threadId: string,
    next: ChatTurn[],
    opts?: { live?: boolean },
  ) => void;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  changeExecutionMode: (mode: AgentExecutionMode) => void;
  executeScan: (opts?: {
    docId?: string;
    attempt?: number;
    includeParagraphs?: boolean;
    signal?: AbortSignal;
  }) => Promise<ScanReport>;
  executeEngineRewrite: (opts?: {
    docId?: string;
    range?: { from: number; to?: number };
    force?: boolean;
    linkedTurnId?: string;
    signal?: AbortSignal;
  }) => Promise<InkwashActionResult>;
  executeEnginePatch: (
    ranges: EnginePatchSegment[],
    opts?: {
      docId?: string;
      aggressive?: boolean;
      bestOf?: number;
      linkedTurnId?: string;
      signal?: AbortSignal;
    },
  ) => Promise<InkwashActionResult>;
  handleGatewayError: (err: unknown) => string;
  onOpenProviderSettings: () => void;
  onErrorToast: (msg: string) => void;
}

export type ActiveScope = { allowedParagraphs: number[]; baseRevisionId: string } | null;

/** Shared runtime context passed into individual tool handler factories. */
export interface AgentToolRuntime {
  docKey: string;
  signal: AbortSignal;
  getCurrentTurnId: () => string;
  getLatestScopedDoc: () => WorkspaceProject;
  resolveScopedDoc: () => Promise<WorkspaceProject | null>;
  applyScopedMutation: (
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  getLatestScope: () => ActiveScope;
  syncScopeToDoc: (doc: WorkspaceProject) => ActiveScope;
  formatCurrentScopeLabel: (doc?: WorkspaceProject) => string;
  inScope: (doc: WorkspaceProject, ranges: Array<{ from: number; to: number }>) => boolean;
  formatScopeShiftNotice: (
    prevAllowed: number[] | null,
    nextDoc: WorkspaceProject,
  ) => string | null;
  selectRevisionDiff: (baseId: string, targetId: string) => void;
  executeScan: UseAgentLoopParams['executeScan'];
  executeEngineRewrite: UseAgentLoopParams['executeEngineRewrite'];
  executeEnginePatch: UseAgentLoopParams['executeEnginePatch'];
  handleGatewayError: UseAgentLoopParams['handleGatewayError'];
}
