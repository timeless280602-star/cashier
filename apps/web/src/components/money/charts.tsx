'use client';
import { useMemo, useState } from 'react';
import { rp } from '@/lib/sales';
import { cn } from '@/lib/utils';

export interface BarPoint {
  date: string; // YYYY-MM-DD
  value: number;
  /** extra rows for the tooltip, e.g. [['HPP', 120000]] */
  detail?: [string, number][];
}

/** 1.250.000 -> "1,3 jt" for axis ticks. */
export function compactRp(n: number) {
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '';
  const f = (x: number) => x.toLocaleString('id-ID', { maximumFractionDigits: x < 10 ? 1 : 0 });
  if (a >= 1e9) return `${s}${f(a / 1e9)} M`;
  if (a >= 1e6) return `${s}${f(a / 1e6)} jt`;
  if (a >= 1e3) return `${s}${f(a / 1e3)} rb`;
  return `${s}${a}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const monthLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/**
 * One series of daily amounts as columns from a single baseline. Positive and negative
 * values take the two poles of the chart palette (polarity), so a day that lost money
 * reads below the line. Long ranges fold into months. Every column is focusable and
 * carries its own tooltip; the same numbers are in the statement beside it.
 */
export function DailyBars({ points, label, height = 132 }: { points: BarPoint[]; label: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const { bars, monthly } = useMemo(() => {
    if (points.length <= 62) return { bars: points.map((p) => ({ ...p, label: dayLabel(p.date) })), monthly: false };
    const by = new Map<string, BarPoint & { label: string }>();
    for (const p of points) {
      const k = p.date.slice(0, 7);
      const cur = by.get(k) ?? { date: `${k}-01`, value: 0, detail: p.detail?.map(([l]) => [l, 0] as [string, number]), label: monthLabel(p.date) };
      cur.value += p.value;
      p.detail?.forEach(([, v], i) => (cur.detail![i]![1] += v));
      by.set(k, cur);
    }
    return { bars: [...by.values()], monthly: true };
  }, [points]);
  if (!bars.length) return null;
  const max = Math.max(0, ...bars.map((b) => b.value));
  const min = Math.min(0, ...bars.map((b) => b.value));
  const span = max - min || 1;
  const zero = (max / span) * height; // px from the top
  const h = hover !== null ? bars[hover] : null;
  return (
    <figure className="relative" aria-label={label}>
      <div className="flex gap-2">
        {/* y ticks: the extremes and zero */}
        <div className="relative w-12 shrink-0 text-right text-[11px] tabular-nums text-muted" style={{ height }} aria-hidden>
          {max > 0 && <span className="absolute right-0 top-0 -translate-y-1/2">{compactRp(max)}</span>}
          <span className="absolute right-0 -translate-y-1/2" style={{ top: zero }}>
            0
          </span>
          {min < 0 && <span className="absolute bottom-0 right-0 translate-y-1/2">{compactRp(min)}</span>}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }} onPointerLeave={() => setHover(null)}>
          {max > 0 && <div className="absolute inset-x-0 top-0 border-t border-border" aria-hidden />}
          {min < 0 && <div className="absolute inset-x-0 bottom-0 border-t border-border" aria-hidden />}
          <div className="absolute inset-x-0 border-t border-edge" style={{ top: zero }} aria-hidden />
          <div role="group" aria-label={label} className="absolute inset-0 flex">
            {bars.map((b, i) => {
              const px = (Math.abs(b.value) / span) * height;
              const neg = b.value < 0;
              return (
                <button
                  key={b.date}
                  type="button"
                  className="group relative h-full min-w-0 flex-1 px-px outline-none"
                  aria-label={`${b.label}: ${rp(b.value)}`}
                  onPointerEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                >
                  <span
                    className={cn(
                      'absolute left-1/2 w-[calc(100%-2px)] max-w-6 -translate-x-1/2 transition-opacity',
                      neg ? 'rounded-b' : 'rounded-t',
                      hover !== null && hover !== i && 'opacity-55',
                      'group-focus-visible:ring-2 group-focus-visible:ring-info',
                    )}
                    style={{
                      background: neg ? 'var(--chart-neg)' : 'var(--chart-pos)',
                      height: Math.max(px, b.value ? 2 : 0),
                      top: neg ? zero : zero - Math.max(px, b.value ? 2 : 0),
                    }}
                  />
                </button>
              );
            })}
          </div>
          {h && hover !== null && (
            <div
              role="status"
              className="pointer-events-none absolute z-10 min-w-40 rounded-md border border-border bg-raised px-3 py-2 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.14)]"
              style={{
                left: `${((hover + 0.5) / bars.length) * 100}%`,
                top: 0,
                transform: `translateX(${hover / bars.length > 0.6 ? 'calc(-100% - 10px)' : '10px'})`,
              }}
            >
              <p className="text-sm font-bold tabular-nums">{rp(h.value)}</p>
              <p className="text-muted">{h.label}</p>
              {h.detail?.map(([l, v]) => (
                <p key={l} className="mt-0.5 flex justify-between gap-4 tabular-nums">
                  <span className="text-muted">{l}</span>
                  <span>{rp(v)}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="ml-14 mt-1 flex justify-between text-[11px] tabular-nums text-muted" aria-hidden>
        <span>{bars[0]!.label}</span>
        {bars.length > 2 && <span>{bars[Math.floor(bars.length / 2)]!.label}</span>}
        {bars.length > 1 && <span>{bars[bars.length - 1]!.label}</span>}
      </div>
      {monthly && <figcaption className="ml-14 mt-1 text-[11px] text-muted">Dijumlah per bulan</figcaption>}
    </figure>
  );
}
