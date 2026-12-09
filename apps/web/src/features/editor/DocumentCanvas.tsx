import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  ChatBubbleLeftEllipsisIcon,
  ClipboardDocumentIcon,
  CursorArrowRaysIcon,
  PencilSquareIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { ChatBubbleLeftEllipsisIcon as ChatSolidIcon } from '@heroicons/react/16/solid';
import { Icon } from '@astryxdesign/core/Icon';
import { Theme } from '@astryxdesign/core/theme';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import type { ParagraphBlock, ScanReport } from '@inkwash/core';
import { readerCssVars, type ReaderSettings } from '../reader/readerSettings';
import { getScanParagraphIndex, paintParagraph } from './highlight';
import { describeAiItem, formatShortRange, type ReviewItem } from './annotations';
import { MarginBalloons, type MarginEntry, type MarginMode } from './MarginBalloons';
import { NoteEditorBox } from './NoteEditorBox';
import { itemSeverity, ReviewBalloon } from './ReviewBalloon';
import {
  createParagraphElement,
  pastePlainTextIntoEditable,
  placeCaretAtEnd,
  populateEditableRoot,
  serializeEditableRoot,
} from './paragraphEditable';
import type { ArticleReviewController } from './useArticleReviewState';
import './DocumentCanvas.css';
import './editor.css';

export interface DocumentCanvasProps {
  review: ArticleReviewController;
  scan: ScanReport | null;
  windowThreshold: number;
  settings: ReaderSettings;
  /** Items shown in the margin (already filtered). */
  marginItems: ReviewItem[];
  marginMode: MarginMode;
  marginWidth: number;
  initialScrollRatio?: number;
  onScrollRatioChange?: (ratio: number) => void;
  onWidthChange?: (width: number) => void;
}

interface TextSelectionTip {
  from: number;
  to: number;
  quote: string;
  top: number;
  left: number;
}

function paraNumOf(node: Node | null): number | null {
  let el: Node | null = node;
  while (el && !(el instanceof HTMLElement)) el = el.parentNode;
  const row = el instanceof HTMLElement ? el.closest<HTMLElement>('[data-para]') : null;
  if (!row) return null;
  const n = Number(row.dataset.para);
  return Number.isInteger(n) ? n : null;
}

function getSelectionEdgeRect(range: Range, edge: 'start' | 'end'): DOMRect {
  const node = edge === 'start' ? range.startContainer : range.endContainer;
  const offset = edge === 'start' ? range.startOffset : range.endOffset;
  if (node.nodeType === Node.TEXT_NODE) {
    const len = node.nodeValue?.length ?? 0;
    if (len > 0) {
      const charRange = document.createRange();
      if (edge === 'start') {
        const s = Math.min(offset, len - 1);
        charRange.setStart(node, s);
        charRange.setEnd(node, s + 1);
      } else {
        const e = Math.max(1, Math.min(offset, len));
        charRange.setStart(node, e - 1);
        charRange.setEnd(node, e);
      }
      const rect = charRange.getBoundingClientRect();
      if (rect.height > 0) return rect;
    }
  }
  const lineRects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 && r.height > 0 && r.height < 64,
  );
  if (lineRects.length > 0) {
    return edge === 'start' ? lineRects[0]! : lineRects[lineRects.length - 1]!;
  }
  return range.getBoundingClientRect();
}

function InlineRangeEditor({
  value,
  startPara,
  showNumbers,
  onChange,
  onPasteDetected,
  onSave,
  onCancel,
}: {
  value: string;
  startPara: number;
  showNumbers: boolean;
  onChange: (v: string) => void;
  onPasteDetected: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const initializedRef = useRef(false);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (lastEmittedRef.current !== value) {
      populateEditableRoot(editor, value);
      lastEmittedRef.current = value;
    }
    if (!initializedRef.current) {
      initializedRef.current = true;
      try {
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch {
        // Ignore in browsers where defaultParagraphSeparator is unsupported.
      }
      editor.focus({ preventScroll: true });
    }
  }, [value]);

  const syncFromDom = () => {
    const editor = editorRef.current;
    if (!editor || isComposingRef.current) return;
    if (editor.childElementCount === 0 && (editor.textContent ?? '').trim() === '') {
      editor.replaceChildren(createParagraphElement(''));
      placeCaretAtEnd(editor.firstElementChild as HTMLElement);
    }
    const next = serializeEditableRoot(editor);
    lastEmittedRef.current = next;
    if (next !== value) {
      onChange(next);
    }
  };

  const handlePaste = (e: ReactClipboardEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    if (!editor) return;
    e.preventDefault();
    onPasteDetected();
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    pastePlainTextIntoEditable(editor, plain);
    syncFromDom();
  };

  return (
    <div
      ref={editorRef}
      className="inkwash-ce-doc inkwash-inline-ce"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label="编辑段落"
      data-numbers={showNumbers ? 'true' : 'false'}
      data-empty={value.trim().length === 0 ? 'true' : 'false'}
      data-placeholder="输入段落内容（回车分段）…"
      style={{ counterReset: `inkwash-para ${startPara - 1}` }}
      onInput={(e) => {
        if (!e.nativeEvent.isComposing) syncFromDom();
      }}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
        syncFromDom();
      }}
      onPaste={handlePaste}
      onDrop={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
          e.preventDefault();
          onSave();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}

/**
 * Reading-first document canvas.
 * - Text column has fixed typography from reader settings; review UI lives in the left gutter
 *   (numbers, selection, heat bar) and the right margin (balloons) so the prose never jumps.
 * - Multi-select: click / Shift+click / drag on gutter numbers, Ctrl/⌘+click on text,
 *   or select text with the mouse and use the floating mini toolbar.
 * - Double-click text to edit in place (same typography, no layout jump).
 */
export function DocumentCanvas({
  review,
  scan,
  windowThreshold,
  settings,
  marginItems,
  marginMode,
  marginWidth,
  initialScrollRatio = 0,
  onScrollRatioChange,
  onWidthChange,
}: DocumentCanvasProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const initialRatioRef = useRef(initialScrollRatio);
  const dragRef = useRef<{
    start: number;
    mode: 'add' | 'remove';
    base: number[];
    moved: boolean;
  } | null>(null);
  const [tip, setTip] = useState<TextSelectionTip | null>(null);

  const { paragraphs, review: built, editing, compose } = review;

  // Observe width for automatic margin mode.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !onWidthChange || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) =>
      onWidthChange(entries[0]?.contentRect.width ?? el.clientWidth),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [onWidthChange]);

  // Restore scroll position synchronously when returning from full-doc edit.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const ratio = initialRatioRef.current;
    if (!el || ratio <= 0 || el.scrollHeight <= el.clientHeight) return;
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * ratio);
  }, []);

  // Per paragraph lookup tables.
  const itemByPara = useMemo(() => {
    const map = new Map<number, { severity: 'warn' | 'hot' | 'note'; hasNote: boolean }>();
    for (const it of built.items) {
      for (const n of it.nums) {
        const prev = map.get(n);
        const sev = it.kind === 'ai' ? it.severity : 'note';
        const rank = (s: string) => (s === 'hot' ? 3 : s === 'warn' ? 2 : 1);
        map.set(n, {
          severity: prev && rank(prev.severity) >= rank(sev) ? prev.severity : sev,
          hasNote: (prev?.hasNote ?? false) || it.kind === 'note',
        });
      }
    }
    return map;
  }, [built.items]);

  const quotesByPara = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const it of built.noteItems) {
      if (!it.note.quote) continue;
      for (const n of it.nums) map.set(n, [...(map.get(n) ?? []), it.note.quote]);
    }
    return map;
  }, [built.noteItems]);

  const activeItem = built.items.find((it) => it.id === review.activeItemId) ?? null;
  const activeNums = useMemo(() => new Set(activeItem?.nums ?? []), [activeItem]);

  // ---------- gutter drag selection ----------
  const applyDrag = useCallback(
    (current: number) => {
      const d = dragRef.current;
      if (!d) return;
      const lo = Math.min(d.start, current);
      const hi = Math.max(d.start, current);
      const span: number[] = [];
      for (let i = lo; i <= hi; i += 1) span.push(i);
      if (d.mode === 'add') review.setSelection([...d.base, ...span], current);
      else
        review.setSelection(
          d.base.filter((n) => n < lo || n > hi),
          current,
        );
    },
    [review],
  );

  useEffect(() => {
    const up = () => {
      dragRef.current = null;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const onGutterMouseDown = (e: ReactMouseEvent, n: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setTip(null);
    if (e.shiftKey) {
      review.extendSelectionTo(n);
      return;
    }
    const mode = review.isSelected(n) ? 'remove' : 'add';
    dragRef.current = { start: n, mode, base: review.selectedNums, moved: false };
    applyDrag(n);
  };

  const onRowMouseEnter = (n: number) => {
    const d = dragRef.current;
    if (!d) return;
    d.moved = true;
    applyDrag(n);
  };

  // ---------- text selection mini toolbar ----------
  const handleMouseUp = (e: ReactMouseEvent) => {
    if (dragRef.current) return;
    const sel = window.getSelection();
    const scroller = scrollRef.current;
    if (!sel || sel.isCollapsed || !scroller || sel.rangeCount === 0) {
      setTip(null);
      return;
    }
    const a = paraNumOf(sel.anchorNode);
    const b = paraNumOf(sel.focusNode);
    if (a === null || b === null) {
      setTip(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const sRect = scroller.getBoundingClientRect();
    const quote = sel.toString().trim();
    if (!quote) {
      setTip(null);
      return;
    }

    let isBackward = a > b;
    if (a === b && sel.anchorNode && sel.focusNode) {
      const dirRange = document.createRange();
      dirRange.setStart(sel.anchorNode, sel.anchorOffset);
      dirRange.setEnd(sel.focusNode, sel.focusOffset);
      isBackward = dirRange.collapsed;
    }

    const startRect = getSelectionEdgeRect(range, 'start');
    const endRect = getSelectionEdgeRect(range, 'end');
    const selTop = startRect.top - sRect.top;
    const selBottom = endRect.bottom - sRect.top;
    const tipHeight = 32;
    const gap = 6;
    const aboveY = selTop - gap - tipHeight;
    const belowY = selBottom + gap;
    const canPlaceAbove = aboveY >= 6;
    const canPlaceBelow = belowY + tipHeight <= scroller.clientHeight - 6;

    let topInView: number;
    if (isBackward) {
      topInView = canPlaceAbove
        ? aboveY
        : canPlaceBelow
          ? belowY
          : Math.max(6, Math.min(scroller.clientHeight - tipHeight - 6, aboveY));
    } else {
      topInView = canPlaceBelow
        ? belowY
        : canPlaceAbove
          ? aboveY
          : Math.max(6, Math.min(scroller.clientHeight - tipHeight - 6, belowY));
    }

    const relX = e.clientX - sRect.left;
    setTip({
      from: Math.min(a, b),
      to: Math.max(a, b),
      quote,
      top: topInView + scroller.scrollTop,
      left: Math.min(Math.max(180, relX), Math.max(180, scroller.clientWidth - 180)),
    });
  };

  useEffect(() => {
    if (!tip) return;
    const onSel = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setTip(null);
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [tip]);

  const tipNums = (t: TextSelectionTip) => {
    const out: number[] = [];
    for (let i = t.from; i <= t.to; i += 1) out.push(i);
    return out;
  };

  // ---------- hover linking (imperative: avoids re-rendering every paragraph) ----------
  const hoverRef = useRef<{ paras: number[]; items: string[] }>({ paras: [], items: [] });
  const setHover = useCallback((paras: number[], itemIds: string[]) => {
    const prev = hoverRef.current;
    for (const n of prev.paras)
      document.getElementById(`doc-para-${n}`)?.removeAttribute('data-hover');
    for (const id of prev.items) {
      document.getElementById(`margin-item-${id}`)?.removeAttribute('data-hover');
      document.getElementById(`margin-marker-${id}`)?.removeAttribute('data-hover');
    }
    for (const n of paras)
      document.getElementById(`doc-para-${n}`)?.setAttribute('data-hover', 'true');
    for (const id of itemIds) {
      document.getElementById(`margin-item-${id}`)?.setAttribute('data-hover', 'true');
      document.getElementById(`margin-marker-${id}`)?.setAttribute('data-hover', 'true');
    }
    hoverRef.current = { paras, items: itemIds };
  }, []);

  const hoverItem = useCallback(
    (item: ReviewItem | null) => setHover(item ? item.nums : [], item ? [item.id] : []),
    [setHover],
  );

  const itemsByParaForHover = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const it of marginItems) {
      for (const n of it.nums) map.set(n, [...(map.get(n) ?? []), it.id]);
    }
    return map;
  }, [marginItems]);

  // ---------- keyboard ----------
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable) {
      return;
    }
    if (e.key === 'Escape') {
      if (tip) setTip(null);
      else if (compose) review.cancelCompose();
      else if (review.selectedNums.length > 0) review.clearSelection();
      else review.clearActive();
    } else if (e.altKey && e.key === 'ArrowDown') {
      e.preventDefault();
      review.jumpItem(1);
    } else if (e.altKey && e.key === 'ArrowUp') {
      e.preventDefault();
      review.jumpItem(-1);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && e.shiftKey) {
      e.preventDefault();
      review.selectAll();
    }
  };

  const scrollRafRef = useRef<number | null>(null);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  // ---------- margin entries ----------
  const activeItemId = review.activeItemId;
  const marginEntries: MarginEntry[] = useMemo(() => {
    const rev = reviewRef.current;
    const list: MarginEntry[] = marginItems.map((it) => {
      const sev = itemSeverity(it);
      const isActive = it.id === activeItemId;
      return {
        id: it.id,
        anchorPara: it.from,
        anchorEnd: it.to,
        node: <ReviewBalloon item={it} review={rev} isActive={isActive} onHover={hoverItem} />,
        marker: (
          <button
            type="button"
            id={`margin-marker-${it.id}`}
            className="inkwash-margin-marker"
            data-severity={sev}
            data-active={isActive ? 'true' : 'false'}
            data-resolved={it.kind === 'note' && it.note.resolved ? 'true' : 'false'}
            title={`${formatShortRange(it.from, it.to)} · ${
              it.kind === 'ai' ? describeAiItem(it) || '局部异味偏高' : it.note.body
            }`}
            onMouseEnter={() => hoverItem(it)}
            onMouseLeave={() => hoverItem(null)}
            onClick={() => (isActive ? reviewRef.current.clearActive() : reviewRef.current.focusItem(it.id))}
          >
            {it.kind === 'note' ? (
              <Icon icon={ChatSolidIcon} size="sm" />
            ) : (
              <span className="inkwash-margin-marker-ai">异</span>
            )}
          </button>
        ),
      };
    });
    if (compose) {
      list.push({
        id: '__compose__',
        anchorPara: compose.from,
        anchorEnd: compose.to,
        node: (
          <div
            className="inkwash-balloon"
            data-kind="compose"
            data-severity="note"
            data-active="true"
          >
            <header className="inkwash-balloon-head">
              <span className="inkwash-balloon-range">
                <span className="inkwash-balloon-mark" aria-hidden>
                  <span className="inkwash-balloon-dot" />
                </span>
                {formatShortRange(compose.from, compose.to)}
              </span>
              <span className="inkwash-balloon-tag" data-severity="note">
                新批注
              </span>
            </header>
            {compose.quote && (
              <blockquote className="inkwash-balloon-quote">「{compose.quote}」</blockquote>
            )}
            <NoteEditorBox
              onCancel={() => reviewRef.current.cancelCompose()}
              onSubmit={(body) => reviewRef.current.commitCompose(body)}
            />
          </div>
        ),
        marker: (
          <span className="inkwash-margin-marker" data-severity="note" data-active="true">
            <Icon icon={ChatSolidIcon} size="sm" />
          </span>
        ),
      });
    }
    return list;
  }, [activeItemId, compose, hoverItem, marginItems]);

  // Avoid full-page ResizeObserver/getBoundingClientRect thrashing on every single inline keystroke.
  const layoutKey = `${settings.fontSize}|${settings.lineHeight}|${settings.paragraphGap}|${settings.contentWidth}|${settings.font}|${settings.indent}|${editing ? `${editing.from}-${editing.to}` : ''}|${paragraphs.length}|${marginMode}|${marginWidth}`;

  const scanIndex = useMemo(() => getScanParagraphIndex(scan), [scan]);

  const margin = (
    <MarginBalloons
      entries={marginEntries}
      activeId={compose ? '__compose__' : review.activeItemId}
      mode={marginMode}
      pageRef={pageRef}
      layoutKey={layoutKey}
    />
  );

  // Handlers for the memoized rows: one stable object that always calls the latest logic,
  // so a keystroke or selection change elsewhere doesn't re-render all paragraphs.
  const rowLogic = {
    mouseEnter: (n: number) => {
      onRowMouseEnter(n);
      setHover([], itemsByParaForHover.get(n) ?? []);
    },
    mouseLeave: () => setHover([], []),
    gutterMouseDown: (e: ReactMouseEvent, n: number) => onGutterMouseDown(e, n),
    textClick: (e: ReactMouseEvent, n: number) => {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        review.toggleParagraph(n);
        return;
      }
      if (e.shiftKey && review.selectedNums.length > 0) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          review.extendSelectionTo(n);
          return;
        }
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      review.focusParagraph(n);
    },
    textDoubleClick: (e: ReactMouseEvent, n: number) => {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      setTip(null);
      review.startEdit(n);
    },
    setEditDraft: (v: string) => review.setEditDraft(v),
    markEditPasted: () => review.markEditPasted(),
    saveEdit: () => review.saveEdit(),
    cancelEdit: () => review.cancelEdit(),
  };
  const rowLogicRef = useRef(rowLogic);
  rowLogicRef.current = rowLogic;
  const rowActions = useMemo<RowActions>(
    () => ({
      mouseEnter: (n) => rowLogicRef.current.mouseEnter(n),
      mouseLeave: () => rowLogicRef.current.mouseLeave(),
      gutterMouseDown: (e, n) => rowLogicRef.current.gutterMouseDown(e, n),
      textClick: (e, n) => rowLogicRef.current.textClick(e, n),
      textDoubleClick: (e, n) => rowLogicRef.current.textDoubleClick(e, n),
      setEditDraft: (v) => rowLogicRef.current.setEditDraft(v),
      markEditPasted: () => rowLogicRef.current.markEditPasted(),
      saveEdit: () => rowLogicRef.current.saveEdit(),
      cancelEdit: () => rowLogicRef.current.cancelEdit(),
    }),
    [],
  );

  const renderRow = (blk: ParagraphBlock) => {
    const n = blk.number;
    if (editing && n > editing.from && n <= editing.to) return null;
    const isEditingHere = editing?.from === n;
    const info = itemByPara.get(n);
    const meta = built.paraMeta[n - 1];
    const showHeat = settings.heat === 'all' || (settings.heat === 'active' && activeNums.has(n));
    return (
      <ParagraphRow
        key={n}
        n={n}
        text={blk.text}
        start={blk.start}
        leadingWs={review.leadingWs}
        heatWindows={showHeat ? (scanIndex?.windowsByPara.get(n) ?? null) : null}
        windowThreshold={windowThreshold}
        quotes={quotesByPara.get(n) ?? EMPTY_QUOTES}
        isSelected={review.isSelected(n)}
        isActive={activeNums.has(n) || review.activeParagraph === n}
        issue={info?.severity ?? 'none'}
        heatIssue={info?.severity ?? meta?.heat ?? 'none'}
        isComposing={Boolean(compose && n >= compose.from && n <= compose.to)}
        showNumbers={settings.showNumbers}
        editDraft={isEditingHere && editing ? editing.draft : null}
        actions={rowActions}
      />
    );
  };

  const showMargin = built.items.length > 0 || marginItems.length > 0 || Boolean(compose);

  return (
    <div
      ref={scrollRef}
      className="inkwash-reader-scroll"
      data-theme={settings.theme}
      style={readerCssVars(settings)}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseUp={handleMouseUp}
      onScroll={(e) => {
        if (!onScrollRatioChange || scrollRafRef.current !== null) return;
        const el = e.currentTarget;
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          const maxScroll = el.scrollHeight - el.clientHeight;
          onScrollRatioChange(maxScroll > 0 ? el.scrollTop / maxScroll : 0);
        });
      }}
    >
      <div
        className="inkwash-reader-stage"
        data-margin={showMargin ? marginMode : 'none'}
        style={{ ['--margin-w' as string]: `${marginWidth}px` }}
        onClick={(e) => {
          const t = e.target as HTMLElement;
          if (!t.closest('.inkwash-rp, .inkwash-margin-slot, .inkwash-margin-pop'))
            review.clearActive();
        }}
      >
        <div
          ref={pageRef}
          className="inkwash-reader-page"
          data-numbers={settings.showNumbers ? 'true' : 'false'}
        >
          {paragraphs.map(renderRow)}
        </div>
        {showMargin &&
          (settings.theme === 'paper' ? (
            margin
          ) : (
            // Reader themes have their own palette; keep buttons inside balloons legible.
            <Theme theme={stoneTheme} mode={settings.theme === 'night' ? 'dark' : 'light'}>
              {margin}
            </Theme>
          ))}
      </div>

      {tip && (
        <div
          className="inkwash-sel-tip"
          style={{ top: tip.top, left: tip.left }}
          onMouseDown={(e) => e.preventDefault()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              review.addToSelection(tipNums(tip));
              window.getSelection()?.removeAllRanges();
              setTip(null);
            }}
          >
            <Icon icon={CursorArrowRaysIcon} size="sm" />
            选中{tip.from === tip.to ? `第 ${tip.from} 段` : ` ${tip.to - tip.from + 1} 段`}
          </button>
          <button
            type="button"
            disabled={review.isLocked}
            title={review.isLocked ? '处理中，暂不可编辑' : `编辑${tip.from === tip.to ? `第 ${tip.from} 段` : `第 ${tip.from}–${tip.to} 段`}`}
            onClick={() => {
              review.startEdit(tip.from, tip.to);
              window.getSelection()?.removeAllRanges();
              setTip(null);
            }}
          >
            <Icon icon={PencilSquareIcon} size="sm" />
            编辑
          </button>
          <button
            type="button"
            onClick={() => {
              review.startCompose(tip.from, tip.to, tip.quote);
              window.getSelection()?.removeAllRanges();
              setTip(null);
            }}
          >
            <Icon icon={ChatBubbleLeftEllipsisIcon} size="sm" />
            批注
          </button>
          <button
            type="button"
            onClick={() => {
              review.askAgent(tipNums(tip), `关于这段文字：「${tip.quote.slice(0, 300)}」`, false);
              window.getSelection()?.removeAllRanges();
              setTip(null);
            }}
          >
            <Icon icon={SparklesIcon} size="sm" />
            问助手
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(tip.quote);
              setTip(null);
            }}
          >
            <Icon icon={ClipboardDocumentIcon} size="sm" />
            复制
          </button>
        </div>
      )}
    </div>
  );
}

type PaintArgs = Parameters<typeof paintParagraph>;

const EMPTY_QUOTES: PaintArgs[5] = [];

interface RowActions {
  mouseEnter: (n: number) => void;
  mouseLeave: () => void;
  gutterMouseDown: (e: ReactMouseEvent, n: number) => void;
  textClick: (e: ReactMouseEvent, n: number) => void;
  textDoubleClick: (e: ReactMouseEvent, n: number) => void;
  setEditDraft: (v: string) => void;
  markEditPasted: () => void;
  saveEdit: () => void;
  cancelEdit: () => void;
}

interface ParagraphRowProps {
  n: number;
  text: string;
  start: number;
  leadingWs: PaintArgs[2];
  heatWindows: PaintArgs[3];
  windowThreshold: number;
  quotes: PaintArgs[5];
  isSelected: boolean;
  isActive: boolean;
  issue: string;
  heatIssue: string;
  isComposing: boolean;
  showNumbers: boolean;
  /** Draft text when this paragraph is being edited in place, otherwise null. */
  editDraft: string | null;
  actions: RowActions;
}

/** One paragraph of the reader. Memoized: re-renders only when its own inputs change. */
const ParagraphRow = memo(function ParagraphRow({
  n,
  text,
  start,
  leadingWs,
  heatWindows,
  windowThreshold,
  quotes,
  isSelected,
  isActive,
  issue,
  heatIssue,
  isComposing,
  showNumbers,
  editDraft,
  actions,
}: ParagraphRowProps) {
  const isEditing = editDraft !== null;
  const slices = useMemo(
    () =>
      isEditing ? [] : paintParagraph(text, start, leadingWs, heatWindows, windowThreshold, quotes),
    [isEditing, text, start, leadingWs, heatWindows, windowThreshold, quotes],
  );
  return (
    <div
      id={`doc-para-${n}`}
      className="inkwash-rp"
      data-para={n}
      data-selected={isSelected ? 'true' : 'false'}
      data-active={isActive ? 'true' : 'false'}
      data-issue={issue}
      data-editing={isEditing ? 'true' : 'false'}
      data-composing={isComposing ? 'true' : 'false'}
      onMouseEnter={() => actions.mouseEnter(n)}
      onMouseLeave={actions.mouseLeave}
    >
      <div
        className="inkwash-rp-gutter"
        onMouseDown={(e) => actions.gutterMouseDown(e, n)}
        title="单击选中 / 拖动连选 / Shift+单击扩展选区"
      >
        {showNumbers && <span className="inkwash-rp-num">{n}</span>}
        <span className="inkwash-rp-heat" data-issue={heatIssue} />
        <span className="inkwash-rp-check" aria-hidden />
      </div>
      <div className="inkwash-rp-body">
        {isEditing ? (
          <InlineRangeEditor
            value={editDraft}
            startPara={n}
            showNumbers={showNumbers}
            onChange={actions.setEditDraft}
            onPasteDetected={actions.markEditPasted}
            onSave={actions.saveEdit}
            onCancel={actions.cancelEdit}
          />
        ) : (
          <p
            className="inkwash-rp-text"
            onClick={(e) => actions.textClick(e, n)}
            onDoubleClick={(e) => actions.textDoubleClick(e, n)}
          >
            {slices.map((sl, idx) =>
              sl.heat === 'none' && !sl.note ? (
                <span key={idx}>{sl.text}</span>
              ) : (
                <mark
                  key={idx}
                  className="inkwash-rp-mark"
                  data-heat={sl.heat}
                  data-note={sl.note ? 'true' : 'false'}
                  title={
                    sl.aiProb !== undefined ? `局部异味指数 ${sl.aiProb.toFixed(2)}` : '批注引用'
                  }
                >
                  {sl.text}
                </mark>
              ),
            )}
          </p>
        )}
      </div>
    </div>
  );
});
