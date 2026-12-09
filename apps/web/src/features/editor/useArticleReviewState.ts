import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createId,
  mergeParagraphNumbers,
  parseParagraphs,
  rebaseNoteAnchors,
  remapParagraphNumbersAfterDiff,
  resolveNoteAnchors,
  spliceParagraphPatches,
  type DocumentNote,
  type ParagraphBlock,
  type ParagraphRange,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import { buildReview, type BuiltReview, type ReviewItem } from './annotations';
import { loadReaderSettings } from '../reader/readerSettings';

export interface AskAgentRequest {
  nums: number[];
  /** Instruction text; when omitted the chat composer is prefilled for the user to complete. */
  instruction?: string;
  autoSend: boolean;
}

export interface UseArticleReviewStateParams {
  doc: WorkspaceProject | null;
  revision: RevisionNode | null;
  windowThreshold: number;
  isLocked: boolean;
  onSaveEdit: (
    newContent: string,
    commitMessage: string,
    options?: { autoFormat?: boolean },
  ) => void;
  onMutateNotes: (mutate: (notes: DocumentNote[]) => DocumentNote[]) => void;
  onAskAgent: (req: AskAgentRequest) => void;
  onPatchViaEngine: (ranges: ParagraphRange[]) => void;
}

export interface EditingState {
  from: number;
  to: number;
  draft: string;
  original: string;
  hasPasted?: boolean;
}

export interface ComposeState {
  from: number;
  to: number;
  quote?: string;
}

export interface ArticleReviewController {
  docId: string | null;
  paragraphs: ParagraphBlock[];
  leadingWs: number;
  review: BuiltReview;
  isLocked: boolean;
  // selection
  selectedNums: number[];
  selectedRanges: ParagraphRange[];
  isSelected: (n: number) => boolean;
  toggleParagraph: (n: number) => void;
  extendSelectionTo: (n: number) => void;
  setSelection: (nums: number[], anchor?: number) => void;
  addToSelection: (nums: number[]) => void;
  removeFromSelection: (nums: number[]) => void;
  selectAllProblems: () => void;
  selectAll: () => void;
  invertSelection: () => void;
  clearSelection: () => void;
  // focus
  activeItemId: string | null;
  activeParagraph: number | null;
  focusItem: (id: string, opts?: { scrollDoc?: boolean }) => void;
  focusParagraph: (n: number) => void;
  clearActive: () => void;
  jumpItem: (delta: number, pool?: ReviewItem[]) => void;
  // inline editing
  editing: EditingState | null;
  startEdit: (from: number, to?: number) => void;
  setEditDraft: (val: string) => void;
  markEditPasted: () => void;
  saveEdit: () => void;
  cancelEdit: () => void;
  // notes
  compose: ComposeState | null;
  startCompose: (from: number, to: number, quote?: string) => void;
  cancelCompose: () => void;
  commitCompose: (body: string) => void;
  updateNote: (id: string, body: string) => void;
  setNoteResolved: (id: string, resolved: boolean) => void;
  deleteNote: (id: string) => void;
  // actions
  askAgent: (nums: number[], instruction?: string, autoSend?: boolean) => void;
  askAgentWithNote: (item: ReviewItem) => void;
  patchViaEngine: (ranges: ParagraphRange[]) => void;
  resetTransientUi: () => void;
}

function uniqSorted(nums: number[]): number[] {
  return [...new Set(nums)].sort((a, b) => a - b);
}

function scrollIntoViewById(id: string, block: ScrollLogicalPosition) {
  requestAnimationFrame(() => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block });
  });
}

export function useArticleReviewState({
  doc,
  revision,
  windowThreshold,
  isLocked,
  onSaveEdit,
  onMutateNotes,
  onAskAgent,
  onPatchViaEngine,
}: UseArticleReviewStateParams): ArticleReviewController {
  const docId = doc?.id ?? null;
  const revisionId = revision?.id ?? null;

  const [selectedNums, setSelectedNums] = useState<number[]>([]);
  const anchorRef = useRef<number | null>(null);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [activeParagraph, setActiveParagraph] = useState<number | null>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [compose, setCompose] = useState<ComposeState | null>(null);

  const normalized = revision ? revision.content.replace(/\r\n/g, '\n') : '';
  const leadingWs = normalized.length - normalized.trimStart().length;
  const paragraphs = useMemo(
    () => (revision ? parseParagraphs(normalized) : []),
    [revision, normalized],
  );
  const paragraphTexts = useMemo(() => paragraphs.map((p) => p.text), [paragraphs]);
  const total = paragraphs.length;

  // Reset transient state when switching documents; remap paragraph selections across
  // revisions of the same document so splits/merges never cause selections to drift.
  const [trackedDoc, setTrackedDoc] = useState(docId);
  const [trackedRev, setTrackedRev] = useState(revisionId);
  const [trackedTexts, setTrackedTexts] = useState<string[]>(paragraphTexts);
  if (trackedDoc !== docId) {
    setTrackedDoc(docId);
    setTrackedRev(revisionId);
    setTrackedTexts(paragraphTexts);
    setSelectedNums([]);
    setActiveItemId(null);
    setActiveParagraph(null);
    setEditing(null);
    setCompose(null);
    anchorRef.current = null;
  } else if (trackedRev !== revisionId) {
    const prevTexts = trackedTexts;
    setTrackedRev(revisionId);
    setTrackedTexts(paragraphTexts);
    if (selectedNums.length > 0) {
      setSelectedNums((prev) => remapParagraphNumbersAfterDiff(prevTexts, paragraphTexts, prev));
    }
    if (anchorRef.current !== null) {
      anchorRef.current =
        remapParagraphNumbersAfterDiff(prevTexts, paragraphTexts, [anchorRef.current])[0] ?? null;
    }
    if (activeParagraph !== null) {
      setActiveParagraph(
        remapParagraphNumbersAfterDiff(prevTexts, paragraphTexts, [activeParagraph])[0] ?? null,
      );
    }
    // Keep an in-progress edit if its original paragraphs still exist (relocate them).
    if (editing) {
      const span = editing.original.split('\n\n');
      let found = -1;
      for (let i = 0; i + span.length <= paragraphTexts.length; i += 1) {
        if (span.every((t, k) => paragraphTexts[i + k] === t)) {
          found = i;
          if (i + 1 >= editing.from) break;
        }
      }
      if (found === -1) setEditing(null);
      else if (found + 1 !== editing.from) {
        setEditing({ ...editing, from: found + 1, to: found + span.length });
      }
    }
  }

  const notes = doc?.notes;
  const resolved = useMemo(() => resolveNoteAnchors(notes ?? [], paragraphs), [notes, paragraphs]);
  const review = useMemo(
    () => buildReview(paragraphs, revision?.scanReport ?? null, windowThreshold, resolved),
    [paragraphs, revision?.scanReport, windowThreshold, resolved],
  );

  // Keep note anchors fresh after edits so future matching stays exact.
  useEffect(() => {
    if (!revisionId || !notes?.length) return;
    const needsRebase = resolved.some((r) => {
      if (r.from === null) return false;
      return r.status === 'fuzzy' || r.from !== r.note.anchorFrom || r.to !== r.note.anchorTo;
    });
    if (!needsRebase) return;
    onMutateNotes((current) => {
      const fresh = resolveNoteAnchors(current, paragraphs);
      return rebaseNoteAnchors(fresh, paragraphs, revisionId);
    });
  }, [notes, onMutateNotes, paragraphs, resolved, revisionId]);

  const selectedRanges = useMemo(() => mergeParagraphNumbers(selectedNums), [selectedNums]);
  const selectedSet = useMemo(() => new Set(selectedNums), [selectedNums]);
  const isSelected = useCallback((n: number) => selectedSet.has(n), [selectedSet]);

  const toggleParagraph = useCallback((n: number) => {
    anchorRef.current = n;
    setSelectedNums((prev) =>
      prev.includes(n) ? prev.filter((x) => x !== n) : uniqSorted([...prev, n]),
    );
  }, []);

  const extendSelectionTo = useCallback((n: number) => {
    const anchor = anchorRef.current;
    if (anchor === null) {
      anchorRef.current = n;
      setSelectedNums((prev) => uniqSorted([...prev, n]));
      return;
    }
    const lo = Math.min(anchor, n);
    const hi = Math.max(anchor, n);
    const span: number[] = [];
    for (let i = lo; i <= hi; i += 1) span.push(i);
    setSelectedNums((prev) => uniqSorted([...prev, ...span]));
  }, []);

  const setSelection = useCallback((nums: number[], anchor?: number) => {
    const next = uniqSorted(nums);
    anchorRef.current = anchor ?? next[next.length - 1] ?? null;
    setSelectedNums(next);
  }, []);

  const addToSelection = useCallback((nums: number[]) => {
    if (nums.length) anchorRef.current = nums[nums.length - 1]!;
    setSelectedNums((prev) => uniqSorted([...prev, ...nums]));
  }, []);

  const removeFromSelection = useCallback((nums: number[]) => {
    const drop = new Set(nums);
    setSelectedNums((prev) => prev.filter((n) => !drop.has(n)));
  }, []);

  const selectAllProblems = useCallback(
    () => setSelection(review.problemNums),
    [review.problemNums, setSelection],
  );
  const selectAll = useCallback(
    () => setSelection(paragraphs.map((p) => p.number)),
    [paragraphs, setSelection],
  );
  const invertSelection = useCallback(() => {
    setSelectedNums((prev) => {
      const s = new Set(prev);
      return paragraphs.map((p) => p.number).filter((n) => !s.has(n));
    });
  }, [paragraphs]);
  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelectedNums([]);
  }, []);

  const focusItem = useCallback(
    (id: string, opts?: { scrollDoc?: boolean }) => {
      setActiveItemId(id);
      const item =
        review.items.find((it) => it.id === id) ?? review.resolvedNotes.find((it) => it.id === id);
      if (item) setActiveParagraph(item.from);
      if (opts?.scrollDoc && item) scrollIntoViewById(`doc-para-${item.from}`, 'center');
    },
    [review.items, review.resolvedNotes],
  );

  const focusParagraph = useCallback(
    (n: number) => {
      setActiveParagraph(n);
      const hit = review.items.find((it) => n >= it.from && n <= it.to);
      setActiveItemId(hit ? hit.id : null);
    },
    [review.items],
  );

  const clearActive = useCallback(() => {
    setActiveItemId(null);
    setActiveParagraph(null);
  }, []);

  const jumpItem = useCallback(
    (delta: number, pool?: ReviewItem[]) => {
      const items = pool ?? review.items;
      if (!items.length) return;
      const curIdx = items.findIndex((it) => it.id === activeItemId);
      const nextIdx =
        curIdx === -1
          ? delta > 0
            ? 0
            : items.length - 1
          : (curIdx + delta + items.length) % items.length;
      const target = items[nextIdx]!;
      setActiveItemId(target.id);
      setActiveParagraph(target.from);
      scrollIntoViewById(`doc-para-${target.from}`, 'center');
    },
    [activeItemId, review.items],
  );

  // ---------- inline editing ----------
  const startEdit = useCallback(
    (from: number, to: number = from) => {
      if (isLocked) return;
      const lo = Math.max(1, Math.min(from, to));
      const hi = Math.min(total, Math.max(from, to));
      const text = paragraphs
        .slice(lo - 1, hi)
        .map((p) => p.text)
        .join('\n\n');
      setCompose(null);
      setEditing({ from: lo, to: hi, draft: text, original: text });
      setActiveParagraph(lo);
    },
    [isLocked, paragraphs, total],
  );

  const setEditDraft = useCallback((val: string) => {
    setEditing((prev) => (prev ? { ...prev, draft: val } : prev));
  }, []);

  const markEditPasted = useCallback(() => {
    setEditing((prev) => (prev && !prev.hasPasted ? { ...prev, hasPasted: true } : prev));
  }, []);

  const saveEdit = useCallback(() => {
    if (!editing || !revision) return;
    const next = editing.draft.replace(/\r\n/g, '\n').trim();
    if (!next || next === editing.original.trim()) {
      setEditing(null);
      return;
    }
    const { content } = spliceParagraphPatches(revision.content, [
      { from: editing.from, to: editing.to, newText: next },
    ]);
    const label =
      editing.from === editing.to ? `第 ${editing.from} 段` : `第 ${editing.from}–${editing.to} 段`;
    onSaveEdit(content, `手动修改${label}`, {
      autoFormat: Boolean(editing.hasPasted && loadReaderSettings().autoFormatText),
    });
    setEditing(null);
  }, [editing, onSaveEdit, revision]);

  const cancelEdit = useCallback(() => setEditing(null), []);

  // ---------- notes ----------
  const startCompose = useCallback(
    (from: number, to: number, quote?: string) => {
      const lo = Math.max(1, Math.min(from, to));
      const hi = Math.min(total, Math.max(from, to), lo + 59); // N03: schema allows 60 anchors
      setEditing(null);
      setCompose({ from: lo, to: hi, ...(quote ? { quote: quote.slice(0, 2000) } : {}) });
      setActiveParagraph(lo);
      setActiveItemId(null);
      scrollIntoViewById(`doc-para-${lo}`, 'nearest');
    },
    [total],
  );

  const cancelCompose = useCallback(() => setCompose(null), []);

  const commitCompose = useCallback(
    (body: string) => {
      const clean = body.trim();
      if (!compose || !clean) return;
      const now = new Date().toISOString();
      const note: DocumentNote = {
        id: createId('note'),
        body: clean.slice(0, 4000),
        ...(compose.quote ? { quote: compose.quote } : {}),
        anchorTexts: paragraphs.slice(compose.from - 1, compose.to).map((p) => p.text),
        anchorFrom: compose.from,
        anchorTo: compose.to,
        ...(revisionId ? { revisionId } : {}),
        resolved: false,
        createdAt: now,
        updatedAt: now,
      };
      onMutateNotes((cur) => [...cur, note]);
      setCompose(null);
      setActiveItemId(`note-${note.id}`);
    },
    [compose, onMutateNotes, paragraphs, revisionId],
  );

  const updateNote = useCallback(
    (id: string, body: string) => {
      const clean = body.trim();
      if (!clean) return;
      onMutateNotes((cur) =>
        cur.map((n) =>
          n.id === id
            ? { ...n, body: clean.slice(0, 4000), updatedAt: new Date().toISOString() }
            : n,
        ),
      );
    },
    [onMutateNotes],
  );

  const setNoteResolved = useCallback(
    (id: string, resolvedFlag: boolean) => {
      onMutateNotes((cur) =>
        cur.map((n) =>
          n.id === id ? { ...n, resolved: resolvedFlag, updatedAt: new Date().toISOString() } : n,
        ),
      );
    },
    [onMutateNotes],
  );

  const deleteNote = useCallback(
    (id: string) => {
      onMutateNotes((cur) => cur.filter((n) => n.id !== id));
      setActiveItemId((prev) => (prev === `note-${id}` ? null : prev));
    },
    [onMutateNotes],
  );

  // ---------- actions ----------
  const askAgent = useCallback(
    (nums: number[], instruction?: string, autoSend = false) => {
      if (!nums.length) return;
      onAskAgent({ nums: uniqSorted(nums), ...(instruction ? { instruction } : {}), autoSend });
    },
    [onAskAgent],
  );

  const askAgentWithNote = useCallback(
    (item: ReviewItem) => {
      if (item.kind === 'note') {
        askAgent(item.nums, `请按我的批注修改这些段落：${item.note.body}`, true);
      } else {
        askAgent(item.nums, undefined, false);
      }
    },
    [askAgent],
  );

  const patchViaEngine = useCallback(
    (ranges: ParagraphRange[]) => {
      if (!ranges.length || isLocked) return;
      onPatchViaEngine(ranges);
    },
    [isLocked, onPatchViaEngine],
  );

  const resetTransientUi = useCallback(() => {
    setEditing(null);
    setCompose(null);
  }, []);

  return useMemo(
    () => ({
      docId,
      paragraphs,
      leadingWs,
      review,
      isLocked,
      selectedNums,
      selectedRanges,
      isSelected,
      toggleParagraph,
      extendSelectionTo,
      setSelection,
      addToSelection,
      removeFromSelection,
      selectAllProblems,
      selectAll,
      invertSelection,
      clearSelection,
      activeItemId,
      activeParagraph,
      focusItem,
      focusParagraph,
      clearActive,
      jumpItem,
      editing,
      startEdit,
      setEditDraft,
      markEditPasted,
      saveEdit,
      cancelEdit,
      compose,
      startCompose,
      cancelCompose,
      commitCompose,
      updateNote,
      setNoteResolved,
      deleteNote,
      askAgent,
      askAgentWithNote,
      patchViaEngine,
      resetTransientUi,
    }),
    [
      activeItemId,
      activeParagraph,
      addToSelection,
      askAgent,
      askAgentWithNote,
      cancelCompose,
      cancelEdit,
      clearActive,
      clearSelection,
      commitCompose,
      compose,
      deleteNote,
      docId,
      editing,
      extendSelectionTo,
      focusItem,
      focusParagraph,
      invertSelection,
      isLocked,
      isSelected,
      jumpItem,
      leadingWs,
      markEditPasted,
      paragraphs,
      patchViaEngine,
      removeFromSelection,
      resetTransientUi,
      review,
      saveEdit,
      selectAll,
      selectAllProblems,
      selectedNums,
      selectedRanges,
      setEditDraft,
      setNoteResolved,
      setSelection,
      startCompose,
      startEdit,
      toggleParagraph,
      updateNote,
    ],
  );
}
