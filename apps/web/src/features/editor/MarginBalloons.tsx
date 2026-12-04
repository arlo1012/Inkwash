import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import './MarginBalloons.css';
import './editor.css';

export interface MarginEntry {
  id: string;
  /** Paragraph number the balloon aligns to. */
  anchorPara: number;
  /** Last paragraph of the range (compact pop-out opens below it). */
  anchorEnd: number;
  /** Full balloon (full mode, or the pop-out card in compact mode). */
  node: ReactNode;
  /** Small marker shown in compact mode. */
  marker: ReactNode;
}

export type MarginMode = 'full' | 'compact';

export interface MarginBalloonsProps {
  entries: MarginEntry[];
  activeId: string | null;
  mode: MarginMode;
  pageRef: RefObject<HTMLElement | null>;
  /** Changes whenever text layout may have changed (settings, content, editing). */
  layoutKey: string;
}

/**
 * Word-like right-margin column. Items align with their anchor paragraph; overlaps are
 * resolved by pushing neighbours away while the active item keeps its exact alignment.
 * In compact mode only small markers live in the margin and the active item pops out
 * as a card over the text edge. Only the margin column grows — the text never moves.
 */
export function MarginBalloons({
  entries,
  activeId,
  mode,
  pageRef,
  layoutKey,
}: MarginBalloonsProps) {
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = useState<Record<string, number>>({});
  const [height, setHeight] = useState(0);
  const [popTop, setPopTop] = useState<number | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [tick, setTick] = useState(0);
  const gap = mode === 'full' ? 3 : 2;

  // Re-layout when the page or any balloon resizes.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    if (pageRef.current) ro.observe(pageRef.current);
    for (const el of itemRefs.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [entries, pageRef, mode]);

  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const pageTop = page.getBoundingClientRect().top;
    const firstPara = mode === 'full' ? page.querySelector<HTMLElement>('.inkwash-rp') : null;
    const bandOffset = firstPara ? (parseFloat(getComputedStyle(firstPara).marginBottom) || 0) / 2 : 0;
    const minTop = -bandOffset;
    const measured = entries
      .map((e) => {
        const para = document.getElementById(`doc-para-${e.anchorPara}`);
        const el = itemRefs.current.get(e.id);
        if (!para || !el) return null;
        return {
          id: e.id,
          desired: para.getBoundingClientRect().top - pageTop - bandOffset,
          h: el.offsetHeight,
        };
      })
      .filter((x): x is { id: string; desired: number; h: number } => x !== null)
      .sort((a, b) => a.desired - b.desired);

    const next: Record<string, number> = {};
    // Compact markers never move for the active item (its card pops out separately).
    const activeIdx = mode === 'full' ? measured.findIndex((m) => m.id === activeId) : -1;
    if (activeIdx >= 0) {
      const a = measured[activeIdx]!;
      // Natural top-down stacking for items before the active one…
      let cur = minTop;
      for (let i = 0; i < activeIdx; i += 1) {
        const m = measured[i]!;
        next[m.id] = Math.max(m.desired, cur);
        cur = next[m.id]! + m.h + gap;
      }
      // …then the active item keeps its exact alignment and pushes earlier ones up if needed.
      next[a.id] = a.desired;
      let floor = a.desired;
      for (let i = activeIdx - 1; i >= 0; i -= 1) {
        const m = measured[i]!;
        const top = Math.min(next[m.id]!, floor - gap - m.h);
        next[m.id] = top;
        floor = top;
      }
      // If pushed above top edge, shift everything down from minTop.
      let cursor = minTop;
      for (let i = 0; i <= activeIdx; i += 1) {
        const m = measured[i]!;
        const top = Math.max(next[m.id]!, cursor);
        next[m.id] = top;
        cursor = top + m.h + gap;
      }
      for (let i = activeIdx + 1; i < measured.length; i += 1) {
        const m = measured[i]!;
        const top = Math.max(m.desired, cursor);
        next[m.id] = top;
        cursor = top + m.h + gap;
      }
    } else {
      let cursor = minTop;
      for (const m of measured) {
        const top = Math.max(m.desired, cursor);
        next[m.id] = top;
        cursor = top + m.h + gap;
      }
    }

    if (mode === 'compact' && activeId) {
      const act = entries.find((e) => e.id === activeId);
      const endPara = act ? document.getElementById(`doc-para-${act.anchorEnd}`) : null;
      const nextPop = endPara ? endPara.getBoundingClientRect().bottom - pageTop + 6 : null;
      setPopTop((prev) => (prev === nextPop ? prev : nextPop));
    }

    const bottom = measured.reduce((acc, m) => Math.max(acc, (next[m.id] ?? 0) + m.h), 0);
    setHeight((prev) => (Math.abs(prev - bottom) > 1 ? bottom : prev));
    setTops((prev) => {
      const keys = Object.keys(next);
      if (
        keys.length === Object.keys(prev).length &&
        keys.every((k) => Math.abs((prev[k] ?? -1) - next[k]!) < 1)
      ) {
        return prev;
      }
      return next;
    });
  }, [entries, activeId, pageRef, layoutKey, tick, gap, mode]);

  const active = mode === 'compact' ? entries.find((e) => e.id === activeId) : undefined;

  // Bring a freshly opened pop-out card into view.
  const activeKey = active?.id ?? null;
  useLayoutEffect(() => {
    if (activeKey && popRef.current) popRef.current.scrollIntoView({ block: 'nearest' });
  }, [activeKey, popTop]);

  return (
    <div
      className="inkwash-margin-col"
      data-mode={mode}
      style={{ minHeight: height }}
      aria-label="页边批注"
    >
      {entries.map((e) => (
        <div
          key={e.id}
          ref={(el) => {
            if (el) itemRefs.current.set(e.id, el);
            else itemRefs.current.delete(e.id);
          }}
          className="inkwash-margin-slot"
          data-placed={tops[e.id] !== undefined ? 'true' : 'false'}
          style={{ transform: `translateY(${tops[e.id] ?? 0}px)` }}
        >
          {mode === 'full' ? e.node : e.marker}
        </div>
      ))}
      {active && (
        <div
          ref={popRef}
          className="inkwash-margin-pop"
          style={{ top: popTop ?? tops[active.id] ?? 0 }}
          onMouseDown={(ev) => ev.stopPropagation()}
        >
          {active.node}
        </div>
      )}
    </div>
  );
}
