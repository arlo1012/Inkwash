import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

export interface MarginEntry {
  id: string;
  /** Paragraph number the balloon aligns to. */
  anchorPara: number;
  node: ReactNode;
}

export interface MarginBalloonsProps {
  entries: MarginEntry[];
  activeId: string | null;
  pageRef: RefObject<HTMLElement | null>;
  /** Changes whenever text layout may have changed (settings, content, editing). */
  layoutKey: string;
}

const GAP = 8;

/**
 * Word-like right-margin balloon column. Balloons align with their anchor paragraph;
 * overlaps are resolved by pushing neighbours away while the active balloon keeps its
 * exact alignment. Only the margin column grows — the text never moves.
 */
export function MarginBalloons({ entries, activeId, pageRef, layoutKey }: MarginBalloonsProps) {
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = useState<Record<string, number>>({});
  const [height, setHeight] = useState(0);
  const [tick, setTick] = useState(0);

  // Re-layout when the page or any balloon resizes.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    if (pageRef.current) ro.observe(pageRef.current);
    for (const el of itemRefs.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [entries, pageRef]);

  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const measured = entries
      .map((e) => {
        const para = document.getElementById(`doc-para-${e.anchorPara}`);
        const el = itemRefs.current.get(e.id);
        if (!para || !el) return null;
        const pageRect = page.getBoundingClientRect();
        const paraRect = para.getBoundingClientRect();
        return { id: e.id, desired: paraRect.top - pageRect.top, h: el.offsetHeight };
      })
      .filter((x): x is { id: string; desired: number; h: number } => x !== null)
      .sort((a, b) => a.desired - b.desired);

    const next: Record<string, number> = {};
    const activeIdx = measured.findIndex((m) => m.id === activeId);
    if (activeIdx >= 0) {
      const a = measured[activeIdx]!;
      next[a.id] = a.desired;
      let floor = a.desired;
      for (let i = activeIdx - 1; i >= 0; i -= 1) {
        const m = measured[i]!;
        const top = Math.min(m.desired, floor - GAP - m.h);
        next[m.id] = top;
        floor = top;
      }
      // If pushed above zero, shift everything down from the top.
      let cursor = 0;
      for (let i = 0; i <= activeIdx; i += 1) {
        const m = measured[i]!;
        const top = Math.max(next[m.id]!, cursor);
        next[m.id] = top;
        cursor = top + m.h + GAP;
      }
      for (let i = activeIdx + 1; i < measured.length; i += 1) {
        const m = measured[i]!;
        const top = Math.max(m.desired, cursor);
        next[m.id] = top;
        cursor = top + m.h + GAP;
      }
    } else {
      let cursor = 0;
      for (const m of measured) {
        const top = Math.max(m.desired, cursor);
        next[m.id] = top;
        cursor = top + m.h + GAP;
      }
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
  }, [entries, activeId, pageRef, layoutKey, tick]);

  return (
    <div className="deai-margin-col" style={{ minHeight: height }} aria-label="页边批注">
      {entries.map((e) => (
        <div
          key={e.id}
          ref={(el) => {
            if (el) itemRefs.current.set(e.id, el);
            else itemRefs.current.delete(e.id);
          }}
          className="deai-margin-slot"
          data-placed={tops[e.id] !== undefined ? 'true' : 'false'}
          style={{ transform: `translateY(${tops[e.id] ?? 0}px)` }}
        >
          {e.node}
        </div>
      ))}
    </div>
  );
}
