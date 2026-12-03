export const OPERATION_LABELS: Readonly<Record<string, string>> = {
  scan: '全文检测',
  surgical: '局部精修',
  'surgical-batch': '批量精修',
  rewrite: '整章改写',
};

export function formatTime(iso: string | null | undefined, emptyFallback = '—'): string {
  if (!iso) return emptyFallback;
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export function formatCompactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDuration(ms: number | null | undefined, emptyFallback = '—'): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return emptyFallback;
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
