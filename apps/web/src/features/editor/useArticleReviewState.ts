import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatParagraphRanges,
  mergeParagraphNumbers,
  parseParagraphs,
  spliceParagraphPatches,
  type ParagraphBlock,
  type ParagraphRange,
  type RevisionNode,
} from '@deai-studio/core';
import {
  annotationToRange,
  buildDocumentAnnotations,
  type BuiltDocumentAnnotations,
  type MarginAnnotation,
} from './annotations';
import { computeParagraphMeta } from './highlight';

function noteStorageKey(docId: string, revisionId: string): string {
  return `deai-studio:user-notes:v1:${docId}:${revisionId}`;
}

function loadStoredNotes(key: string): Record<number, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<number, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(k);
      if (Number.isInteger(n) && n >= 1 && typeof v === 'string' && v.trim()) {
        out[n] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export interface UseArticleReviewStateParams {
  docId: string | null;
  revision: RevisionNode | null;
  windowThreshold: number;
  onSaveEdit: (newContent: string, commitMessage: string) => void;
  onSendSelectedToAgent: (ranges: ParagraphRange[], prompt: string) => void;
  onPatchSelectedViaEngine: (ranges: ParagraphRange[]) => void;
  onEnsureReviewVisible: () => void;
}

export interface ArticleReviewController {
  paragraphs: ParagraphBlock[];
  leadingWs: number;
  built: BuiltDocumentAnnotations;
  selectedNums: number[];
  selectedRanges: ParagraphRange[];
  allProblemNums: number[];
  allProblemsSelected: boolean;
  activeAnnotationId: string | null;
  safeAnnIdx: number;
  editingParaNum: number | null;
  editingParaDraft: string;
  editingOriginalText: string;
  composeNoteParagraphs: number[] | null;
  userNotes: Record<number, string>;
  handleSelectParagraphClick: (paraNum: number, shiftKey: boolean) => void;
  toggleSelectParagraphs: (nums: number[]) => void;
  toggleSelectAllProblems: () => void;
  clearSelection: () => void;
  focusAnnotation: (
    id: string,
    opts?: { scrollDoc?: boolean; scrollCard?: boolean; openPanel?: boolean },
  ) => void;
  jumpToAnnotation: (delta: number) => void;
  saveUserNote: (nums: number[], note: string) => void;
  startParagraphEdit: (blk: ParagraphBlock) => void;
  setEditingParaDraft: (val: string) => void;
  saveParagraphEdit: () => void;
  cancelParagraphEdit: () => void;
  startComposeNote: (nums: number[]) => void;
  cancelComposeNote: () => void;
  commitComposeNote: (note: string) => void;
  sendAnnotationToAgent: (ann: MarginAnnotation) => void;
  patchAnnotationViaEngine: (ann: MarginAnnotation) => void;
  sendSelectionToAgent: () => void;
  patchSelectionViaEngine: () => void;
  resetTransientUi: () => void;
}

const EMPTY_BUILT: BuiltDocumentAnnotations = {
  runs: [],
  annotations: [],
  annotatedParagraphCount: 0,
};

export function useArticleReviewState({
  docId,
  revision,
  windowThreshold,
  onSaveEdit,
  onSendSelectedToAgent,
  onPatchSelectedViaEngine,
  onEnsureReviewVisible,
}: UseArticleReviewStateParams): ArticleReviewController {
  const storageKey = docId && revision ? noteStorageKey(docId, revision.id) : '';
  const [trackedKey, setTrackedKey] = useState(storageKey);
  const [userNotes, setUserNotes] = useState<Record<number, string>>(() =>
    storageKey ? loadStoredNotes(storageKey) : {},
  );

  const [selectedNums, setSelectedNums] = useState<number[]>([]);
  const lastSelectedParaRef = useRef<number | null>(null);
  const [activeAnnIdx, setActiveAnnIdx] = useState(0);

  const [editingParaNum, setEditingParaNum] = useState<number | null>(null);
  const [editingParaDraft, setEditingParaDraft] = useState('');
  const [composeNoteParagraphs, setComposeNoteParagraphs] = useState<number[] | null>(null);

  if (storageKey !== trackedKey) {
    setTrackedKey(storageKey);
    setUserNotes(storageKey ? loadStoredNotes(storageKey) : {});
    setEditingParaNum(null);
    setEditingParaDraft('');
    setComposeNoteParagraphs(null);
    setSelectedNums([]);
    lastSelectedParaRef.current = null;
    setActiveAnnIdx(0);
  }

  useEffect(() => {
    if (!storageKey) return;
    try {
      if (Object.keys(userNotes).length === 0) {
        window.localStorage.removeItem(storageKey);
      } else {
        window.localStorage.setItem(storageKey, JSON.stringify(userNotes));
      }
    } catch {
      // ignore storage quota errors
    }
  }, [storageKey, userNotes]);

  const normalized = revision ? revision.content.replace(/\r\n/g, '\n') : '';
  const leadingWs = normalized.length - normalized.trimStart().length;
  const paragraphs = useMemo(
    () => (revision ? parseParagraphs(normalized) : []),
    [revision, normalized],
  );
  const scan = revision?.scanReport ?? null;

  const built = useMemo(
    () =>
      revision
        ? buildDocumentAnnotations(paragraphs, scan, windowThreshold, userNotes)
        : EMPTY_BUILT,
    [revision, paragraphs, scan, windowThreshold, userNotes],
  );

  const safeAnnIdx =
    built.annotations.length > 0 ? Math.min(activeAnnIdx, built.annotations.length - 1) : 0;
  const activeAnnotationId = built.annotations[safeAnnIdx]?.id ?? null;

  const allProblemNums = useMemo(
    () => [...new Set(built.annotations.flatMap((a) => a.paragraphNumbers))].sort((a, b) => a - b),
    [built.annotations],
  );
  const allProblemsSelected =
    allProblemNums.length > 0 && allProblemNums.every((n) => selectedNums.includes(n));
  const selectedRanges = useMemo(() => mergeParagraphNumbers(selectedNums), [selectedNums]);

  const editingOriginalText =
    editingParaNum !== null
      ? (paragraphs.find((p) => p.number === editingParaNum)?.text ?? '')
      : '';

  const handleSelectParagraphClick = useCallback((paraNum: number, shiftKey: boolean) => {
    if (shiftKey && lastSelectedParaRef.current !== null) {
      const lo = Math.min(lastSelectedParaRef.current, paraNum);
      const hi = Math.max(lastSelectedParaRef.current, paraNum);
      const rangeNums: number[] = [];
      for (let i = lo; i <= hi; i += 1) rangeNums.push(i);
      setSelectedNums((prev) => [...new Set([...prev, ...rangeNums])].sort((a, b) => a - b));
      lastSelectedParaRef.current = paraNum;
      return;
    }
    lastSelectedParaRef.current = paraNum;
    setSelectedNums((prev) =>
      prev.includes(paraNum)
        ? prev.filter((n) => n !== paraNum)
        : [...prev, paraNum].sort((a, b) => a - b),
    );
  }, []);

  const toggleSelectParagraphs = useCallback((nums: number[]) => {
    if (nums.length > 0) lastSelectedParaRef.current = nums[nums.length - 1]!;
    setSelectedNums((prev) => {
      const set = new Set(prev);
      const everyIn = nums.every((n) => set.has(n));
      if (everyIn) {
        for (const n of nums) set.delete(n);
      } else {
        for (const n of nums) set.add(n);
      }
      return [...set].sort((a, b) => a - b);
    });
  }, []);

  const toggleSelectAllProblems = useCallback(() => {
    if (allProblemNums.length === 0) return;
    setSelectedNums((prev) => {
      const everyIn = allProblemNums.every((n) => prev.includes(n));
      if (everyIn) {
        return prev.filter((n) => !allProblemNums.includes(n));
      }
      return [...new Set([...prev, ...allProblemNums])].sort((a, b) => a - b);
    });
  }, [allProblemNums]);

  const clearSelection = useCallback(() => {
    setSelectedNums([]);
    lastSelectedParaRef.current = null;
  }, []);

  const focusAnnotation = useCallback(
    (
      id: string,
      opts?: { scrollDoc?: boolean; scrollCard?: boolean; openPanel?: boolean },
    ) => {
      const idx = built.annotations.findIndex((a) => a.id === id);
      if (idx >= 0) setActiveAnnIdx(idx);
      if (opts?.openPanel) onEnsureReviewVisible();
      if (opts?.scrollDoc) {
        requestAnimationFrame(() => {
          document.getElementById(`word-ann-${id}`)?.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
          });
        });
      }
      if (opts?.scrollCard) {
        requestAnimationFrame(() => {
          document.getElementById(`inspector-ann-${id}`)?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
          });
        });
      }
    },
    [built.annotations, onEnsureReviewVisible],
  );

  const jumpToAnnotation = useCallback(
    (delta: number) => {
      if (!built.annotations.length) return;
      const nextIdx = (safeAnnIdx + delta + built.annotations.length) % built.annotations.length;
      const target = built.annotations[nextIdx];
      if (!target) return;
      setActiveAnnIdx(nextIdx);
      onEnsureReviewVisible();
      requestAnimationFrame(() => {
        document.getElementById(`word-ann-${target.id}`)?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
        document.getElementById(`inspector-ann-${target.id}`)?.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
        });
      });
    },
    [built.annotations, onEnsureReviewVisible, safeAnnIdx],
  );

  const saveUserNote = useCallback((nums: number[], note: string) => {
    setUserNotes((prev) => {
      const next = { ...prev };
      const cleaned = note.trim();
      for (const n of nums) {
        if (cleaned) next[n] = cleaned;
        else delete next[n];
      }
      return next;
    });
  }, []);

  const startParagraphEdit = useCallback(
    (blk: ParagraphBlock) => {
      setComposeNoteParagraphs(null);
      setEditingParaNum(blk.number);
      setEditingParaDraft(blk.text);
      onEnsureReviewVisible();
    },
    [onEnsureReviewVisible],
  );

  const saveParagraphEdit = useCallback(() => {
    if (!revision || editingParaNum === null) return;
    const orig = paragraphs.find((p) => p.number === editingParaNum);
    const nextText = editingParaDraft.trim();
    if (!orig || !nextText || nextText === orig.text.trim()) {
      setEditingParaNum(null);
      return;
    }
    const { content } = spliceParagraphPatches(revision.content, [
      { from: editingParaNum, newText: nextText },
    ]);
    onSaveEdit(content, `修改第 ${editingParaNum} 段`);
    setEditingParaNum(null);
  }, [editingParaDraft, editingParaNum, onSaveEdit, paragraphs, revision]);

  const cancelParagraphEdit = useCallback(() => {
    setEditingParaNum(null);
  }, []);

  const startComposeNote = useCallback(
    (nums: number[]) => {
      if (!nums.length) return;
      setEditingParaNum(null);
      setComposeNoteParagraphs([...nums].sort((a, b) => a - b));
      onEnsureReviewVisible();
    },
    [onEnsureReviewVisible],
  );

  const cancelComposeNote = useCallback(() => {
    setComposeNoteParagraphs(null);
  }, []);

  const commitComposeNote = useCallback(
    (note: string) => {
      if (!composeNoteParagraphs?.length || !note.trim()) return;
      saveUserNote(composeNoteParagraphs, note.trim());
      setComposeNoteParagraphs(null);
    },
    [composeNoteParagraphs, saveUserNote],
  );

  const buildAgentPromptForNums = useCallback(
    (nums: number[]) => {
      const ranges = mergeParagraphNumbers(nums);
      const rangeLabel = formatParagraphRanges(ranges);
      const details = nums
        .map((n) => {
          const m = computeParagraphMeta(n, scan, windowThreshold);
          const tags = m.defects
            .filter((d) => d.topCategory !== 'none')
            .map((d) => d.topCategoryLabel)
            .join('/');
          const note = userNotes[n]?.trim();
          const parts: string[] = [];
          if (m.maxAi !== null && m.maxAi >= 0.05) parts.push(`AI=${m.maxAi.toFixed(2)}`);
          if (tags) parts.push(tags);
          if (note) parts.push(`作者评价：${note}`);
          return `[P${n}]${parts.length ? `（${parts.join('；')}）` : ''}`;
        })
        .join('、');

      return {
        ranges,
        prompt: `请严格按我的要求，针对我选中的 ${rangeLabel}（${details}）调用 patch_paragraphs 进行定点精修（即使整篇已达全绿，也请直接按上述问题点与我的评价进行修改，其余未选中段落保持一字不动），改完后补一次 scan_article 复检。`,
      };
    },
    [scan, userNotes, windowThreshold],
  );

  const sendAnnotationToAgent = useCallback(
    (ann: MarginAnnotation) => {
      const { ranges, prompt } = buildAgentPromptForNums(ann.paragraphNumbers);
      onSendSelectedToAgent(ranges, prompt);
    },
    [buildAgentPromptForNums, onSendSelectedToAgent],
  );

  const patchAnnotationViaEngine = useCallback(
    (ann: MarginAnnotation) => {
      onPatchSelectedViaEngine([annotationToRange(ann)]);
    },
    [onPatchSelectedViaEngine],
  );

  const sendSelectionToAgent = useCallback(() => {
    if (!selectedNums.length) return;
    const { ranges, prompt } = buildAgentPromptForNums(selectedNums);
    onSendSelectedToAgent(ranges, prompt);
    setSelectedNums([]);
  }, [buildAgentPromptForNums, onSendSelectedToAgent, selectedNums]);

  const patchSelectionViaEngine = useCallback(() => {
    if (!selectedRanges.length) return;
    onPatchSelectedViaEngine(selectedRanges);
    setSelectedNums([]);
  }, [onPatchSelectedViaEngine, selectedRanges]);

  const resetTransientUi = useCallback(() => {
    setEditingParaNum(null);
    setComposeNoteParagraphs(null);
  }, []);

  return {
    paragraphs,
    leadingWs,
    built,
    selectedNums,
    selectedRanges,
    allProblemNums,
    allProblemsSelected,
    activeAnnotationId,
    safeAnnIdx,
    editingParaNum,
    editingParaDraft,
    editingOriginalText,
    composeNoteParagraphs,
    userNotes,
    handleSelectParagraphClick,
    toggleSelectParagraphs,
    toggleSelectAllProblems,
    clearSelection,
    focusAnnotation,
    jumpToAnnotation,
    saveUserNote,
    startParagraphEdit,
    setEditingParaDraft,
    saveParagraphEdit,
    cancelParagraphEdit,
    startComposeNote,
    cancelComposeNote,
    commitComposeNote,
    sendAnnotationToAgent,
    patchAnnotationViaEngine,
    sendSelectionToAgent,
    patchSelectionViaEngine,
    resetTransientUi,
  };
}
