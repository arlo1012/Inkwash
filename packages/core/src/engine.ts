/**
 * Zero-Zod pure engine entrypoint (`@inkwash/core/engine`).
 * Keeps CLI bundles and browser Web Workers tiny (~55 KB vs 985 KB) by never importing Zod at runtime.
 */
export type * from './schemas/inkwash.js';
export type * from './schemas/vcs.js';
export type * from './schemas/annotations.js';
export type * from './schemas/traces.js';
export type * from './schemas/agent.js';

export * from './inkwash/constants.js';
export * from './inkwash/presets.js';
export * from './inkwash/paragraphs.js';
export * from './inkwash/alignment.js';
export * from './inkwash/quality.js';
export * from './inkwash/surgical.js';
export * from './inkwash/export-txt.js';
export * from './inkwash/physical-metrics.js';
export * from './inkwash/notes.js';
export * from './inkwash/note-anchors.js';
export * from './inkwash/tokens.js';
export * from './inkwash/trace-builder.js';
export * from './inkwash/guardrails.js';

export * from './vcs/dag.js';
export * from './vcs/diff.js';
export * from './vcs/project.js';
