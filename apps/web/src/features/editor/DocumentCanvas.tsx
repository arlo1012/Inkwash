import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  ChatBubbleLeftEllipsisIcon,
  ClipboardDocumentIcon,
  CursorArrowRaysIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { ChatBubbleLeftEllipsisIcon as ChatSolidIcon } from '@heroicons/react/16/solid';
import { Icon } from '@astryxdesign/core/Icon';
import { Theme } from '@astryxdesign/core/theme';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import type { ParagraphBlock, ScanReport } from '@deai-studio/core';
import { readerCssVars, type ReaderSettings } from '../reader/readerSettings';
import { paintParagraph } from './highlight';
import { describeAiItem, formatShortRange, type ReviewItem } from './annotations';
import { MarginBalloons, type MarginEntry, type MarginMode } from './MarginBalloons';
import { NoteEditorBox } from './NoteEditorBox';
import { itemSeverity, ReviewBalloon } from './ReviewBalloon';
import type { ArticleReviewController } from './useArticleReviewState';

export interface DocumentCanvasProps {
  review: ArticleReviewController;
  scan: ScanReport | null;
  windowThreshold: number;
  settings: ReaderSettings;
  /** Items shown in the margin (already filtered). */
  marginItems: ReviewItem[];
  marginMode: MarginMode;
  marginWidth: number;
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

function InlineRangeEditor({
  value,
  onChange,
  onSave,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
  }, []);
  return (
    <textarea
      ref={ref}
      className="deai-rp-textarea"
      aria-label="编辑段落"
      value={value}
      onChange={(e) => onChange(e.target.value)}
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
  onWidthChange,
}: DocumentCanvasProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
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
  const handleMouseUp = () => {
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
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const sRect = scroller.getBoundingClientRect();
    const quote = sel.toString().trim();
    if (!quote) {
      setTip(null);
      return;
    }
    setTip({
      from: Math.min(a, b),
      to: Math.max(a, b),
      quote,
      top: Math.max(4, rect.top - sRect.top + scroller.scrollTop - 46),
      left: Math.min(
        Math.max(120, rect.left - sRect.left + rect.width / 2),
        Math.max(120, scroller.clientWidth - 120),
      ),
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
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') return;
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

  // ---------- margin entries ----------
  const marginEntries: MarginEntry[] = useMemo(() => {
    const list: MarginEntry[] = marginItems.map((it) => {
      const sev = itemSeverity(it);
      const isActive = it.id === review.activeItemId;
      return {
        id: it.id,
        anchorPara: it.from,
        anchorEnd: it.to,
        node: <ReviewBalloon item={it} review={review} isActive={isActive} onHover={hoverItem} />,
        marker: (
          <button
            type="button"
            id={`margin-marker-${it.id}`}
            className="deai-margin-marker"
            data-severity={sev}
            data-active={isActive ? 'true' : 'false'}
            data-resolved={it.kind === 'note' && it.note.resolved ? 'true' : 'false'}
            title={`${formatShortRange(it.from, it.to)} · ${
              it.kind === 'ai' ? describeAiItem(it) || 'AI 概率偏高' : it.note.body
            }`}
            onMouseEnter={() => hoverItem(it)}
            onMouseLeave={() => hoverItem(null)}
            onClick={() => (isActive ? review.clearActive() : review.focusItem(it.id))}
          >
            {it.kind === 'note' ? (
              <Icon icon={ChatSolidIcon} size="sm" />
            ) : (
              <span className="deai-margin-marker-ai">AI</span>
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
          <div className="deai-balloon" data-kind="compose" data-severity="note" data-active="true">
            <header className="deai-balloon-head">
              <span className="deai-balloon-range">
                <span className="deai-balloon-mark" aria-hidden>
                  <span className="deai-balloon-dot" />
                </span>
                {formatShortRange(compose.from, compose.to)}
              </span>
              <span className="deai-balloon-tag" data-severity="note">
                新批注
              </span>
            </header>
            {compose.quote && (
              <blockquote className="deai-balloon-quote">「{compose.quote}」</blockquote>
            )}
            <NoteEditorBox onCancel={review.cancelCompose} onSubmit={review.commitCompose} />
          </div>
        ),
        marker: (
          <span className="deai-margin-marker" data-severity="note" data-active="true">
            <Icon icon={ChatSolidIcon} size="sm" />
          </span>
        ),
      });
    }
    return list;
  }, [compose, hoverItem, marginItems, review]);

  const layoutKey = `${settings.fontSize}|${settings.lineHeight}|${settings.paragraphGap}|${settings.contentWidth}|${settings.font}|${settings.indent}|${editing ? `${editing.from}-${editing.to}-${editing.draft.length}` : ''}|${paragraphs.length}|${marginMode}|${marginWidth}`;

  const heatWindows = scan?.windows ?? null;

  const margin = (
    <MarginBalloons
      entries={marginEntries}
      activeId={compose ? '__compose__' : review.activeItemId}
      mode={marginMode}
      pageRef={pageRef}
      layoutKey={layoutKey}
    />
  );

  const renderRow = (blk: ParagraphBlock) => {
    const n = blk.number;
    if (editing && n > editing.from && n <= editing.to) return null;
    const isEditingHere = editing?.from === n;
    const info = itemByPara.get(n);
    const meta = built.paraMeta[n - 1];
    const showHeat = settings.heat === 'all' || (settings.heat === 'active' && activeNums.has(n));
    const slices = isEditingHere
      ? []
      : paintParagraph(
          blk.text,
          blk.start,
          review.leadingWs,
          showHeat ? heatWindows : null,
          windowThreshold,
          quotesByPara.get(n) ?? [],
        );

    return (
      <div
        key={n}
        id={`doc-para-${n}`}
        className="deai-rp"
        data-para={n}
        data-selected={review.isSelected(n) ? 'true' : 'false'}
        data-active={activeNums.has(n) || review.activeParagraph === n ? 'true' : 'false'}
        data-issue={info?.severity ?? 'none'}
        data-editing={isEditingHere ? 'true' : 'false'}
        data-composing={compose && n >= compose.from && n <= compose.to ? 'true' : 'false'}
        onMouseEnter={() => {
          onRowMouseEnter(n);
          setHover([], itemsByParaForHover.get(n) ?? []);
        }}
        onMouseLeave={() => setHover([], [])}
      >
        <div
          className="deai-rp-gutter"
          onMouseDown={(e) => onGutterMouseDown(e, n)}
          title="单击选中 / 拖动连选 / Shift+单击扩展选区"
        >
          {settings.showNumbers && <span className="deai-rp-num">{n}</span>}
          <span className="deai-rp-heat" data-issue={info?.severity ?? meta?.heat ?? 'none'} />
          <span className="deai-rp-check" aria-hidden />
        </div>
        <div className="deai-rp-body">
          {isEditingHere && editing ? (
            <InlineRangeEditor
              value={editing.draft}
              onChange={review.setEditDraft}
              onSave={review.saveEdit}
              onCancel={review.cancelEdit}
            />
          ) : (
            <p
              className="deai-rp-text"
              onClick={(e) => {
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
              }}
              onDoubleClick={(e) => {
                e.preventDefault();
                window.getSelection()?.removeAllRanges();
                setTip(null);
                review.startEdit(n);
              }}
            >
              {slices.map((sl, idx) =>
                sl.heat === 'none' && !sl.note ? (
                  <span key={idx}>{sl.text}</span>
                ) : (
                  <mark
                    key={idx}
                    className="deai-rp-mark"
                    data-heat={sl.heat}
                    data-note={sl.note ? 'true' : 'false'}
                    title={
                      sl.aiProb !== undefined ? `局部 AI 概率 ${sl.aiProb.toFixed(2)}` : '批注引用'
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
  };

  return (
    <div
      ref={scrollRef}
      className="deai-reader-scroll"
      data-theme={settings.theme}
      style={readerCssVars(settings)}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseUp={handleMouseUp}
    >
      <div
        className="deai-reader-stage"
        data-margin={marginMode}
        style={{ ['--margin-w' as string]: `${marginWidth}px` }}
        onClick={(e) => {
          const t = e.target as HTMLElement;
          if (!t.closest('.deai-rp, .deai-margin-slot, .deai-margin-pop')) review.clearActive();
        }}
      >
        <div
          ref={pageRef}
          className="deai-reader-page"
          data-numbers={settings.showNumbers ? 'true' : 'false'}
        >
          {paragraphs.map(renderRow)}
        </div>
        {settings.theme === 'paper' ? (
          margin
        ) : (
          // Reader themes have their own palette; keep buttons inside balloons legible.
          <Theme theme={stoneTheme} mode={settings.theme === 'night' ? 'dark' : 'light'}>
            {margin}
          </Theme>
        )}
      </div>

      {tip && (
        <div
          className="deai-sel-tip"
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
