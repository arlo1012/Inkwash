import { useState } from 'react';
import { TextInput } from '@astryxdesign/core/TextInput';

export interface NumericBounds {
  min: number;
  max: number;
  integer?: boolean;
}

/**
 * Parses and clamps a numeric draft string on commit (`blur` / `Enter`).
 * Returns `fallback` when the draft is empty or not a finite number.
 */
export function resolveCommittedNumber(
  raw: string,
  fallback: number,
  bounds: NumericBounds,
): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = bounds.integer ? Number.parseInt(trimmed, 10) : Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  const normalized = bounds.integer ? Math.trunc(parsed) : parsed;
  return Math.max(bounds.min, Math.min(bounds.max, normalized));
}

/**
 * Returns an eager in-range value while typing when the string is a complete valid number
 * within `[min, max]` without trailing decimal dot / trailing decimal zeros that would
 * reformat under the user's cursor; otherwise returns `null`.
 */
export function parseEagerInRangeNumber(raw: string, bounds: NumericBounds): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (bounds.integer) {
    if (!/^-?\d+$/.test(trimmed)) return null;
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(n) || n < bounds.min || n > bounds.max) return null;
    return n;
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < bounds.min || n > bounds.max) return null;
  return n;
}

export interface DraftNumberInputProps {
  label: string;
  isLabelHidden?: boolean;
  width?: number | string;
  placeholder?: string;
  value: number;
  min: number;
  max: number;
  integer?: boolean;
  onCommit: (next: number) => void;
}

export function DraftNumberInput({
  label,
  isLabelHidden,
  width,
  placeholder,
  value,
  min,
  max,
  integer = false,
  onCommit,
}: DraftNumberInputProps) {
  const [isFocused, setIsFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(value));

  const commitDraft = (raw: string) => {
    const committed = resolveCommittedNumber(raw, value, { min, max, integer });
    setDraft(String(committed));
    if (committed !== value) {
      onCommit(committed);
    }
  };

  return (
    <TextInput
      label={label}
      isLabelHidden={isLabelHidden}
      width={width}
      placeholder={placeholder}
      inputMode={integer ? 'numeric' : 'decimal'}
      value={isFocused ? draft : String(value)}
      onFocus={() => {
        setDraft(String(value));
        setIsFocused(true);
      }}
      onChange={(nextRaw) => {
        setDraft(nextRaw);
        const eager = parseEagerInRangeNumber(nextRaw, { min, max, integer });
        if (eager !== null && eager !== value) {
          onCommit(eager);
        }
      }}
      onBlur={() => {
        setIsFocused(false);
        commitDraft(draft);
      }}
      onEnter={() => {
        commitDraft(draft);
      }}
    />
  );
}
