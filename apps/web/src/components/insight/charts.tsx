'use client';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { compactRp } from '@/components/money/charts';
import {
  dayShort,
  hourLabel,
  MENU_CLASS,
  pctText,
  WEEKDAYS,
  WEEKDAYS_SHORT,
  type HourCell,
  type MenuClass,
  type MenuItem,
} from '@/lib/insight';
import { rp } from '@/lib/sales';
import { cn } from '@/lib/utils';

// Charts follow the TENANT OS chart rules: one axis, one hue for magnitude (copper ramp), thin marks with
// rounded data ends, a tooltip on every mark, numbers in text colours, and the same numbers in a table nearby.

/** Change against the previous period: arrow + sign + words, never colour alone. `goodWhenUp` flips for costs. */
export function Delta({
  value,
  goodWhenUp = true,
  className,
  suffix = 'vs periode sebelumnya',
}: {
  value: number | null;
  goodWhenUp?: boolean;
  className?: string;
  suffix?: string | null;
}) {
  if (value === null)
    return <span className={cn('text-xs text-muted', className)}>Belum ada pembanding</span>;
  const up = value > 0;
  const flat = value === 0;
  const good = flat ? null : up === goodWhenUp;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', className)}>
      <span
        className={cn(
          'inline-flex items-center gap-0.5 font-semibold tabular-nums',
          good === null ? 'text-muted' : good ? 'text-success-text' : 'text-danger-text',
        )}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {pctText(value)}
      </span>
      {suffix && <span className="text-muted">{suffix}</span>}
    </span>
  );
}

/** Tooltip box positioned by the caller. */
function Tip({ children, style }: { children: ReactNode; style: React.CSSProperties }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-20 min-w-36 rounded-md border border-border bg-raised px-3 py-2 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.14)]"
      style={style}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- heatmap: weekday × hour, one hue light → dark

const RAMP = [0, 14, 30, 50, 72, 100];
const shade = (v: number, max: number) => {
  if (!v || !max) return 'var(--surface-2)';
  const step = Math.min(RAMP.length - 1, 1 + Math.floor((v / max) * (RAMP.length - 1.0001)));
  return `color-mix(in oklab, var(--chart-pos) ${RAMP[step]}%, var(--surface))`;
};

export function HourHeatmap({
  cells,
  metric = 'orders',
  from = 6,
  to = 22,
  compact,
}: {
  cells: HourCell[];
  metric?: 'orders' | 'sales';
  from?: number;
  to?: number;
  compact?: boolean;
}) {
  const [hover, setHover] = useState<HourCell | null>(null);
  const hours = useMemo(() => {
    const seen = cells.filter((c) => c.orders > 0).map((c) => c.hour);
    const lo = Math.min(from, ...seen);
    const hi = Math.max(to, ...seen);
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  }, [cells, from, to]);
  const at = (d: number, h: number) => cells.find((c) => c.weekday === d && c.hour === h);
  const val = (c?: HourCell) => (c ? (metric === 'orders' ? c.orders : c.sales) : 0);
  const max = Math.max(0, ...cells.map((c) => val(c)));
  const order = [1, 2, 3, 4, 5, 6, 0]; // Monday first
  const peak = cells.reduce<HourCell | null>((b, c) => (!b || val(c) > val(b) ? c : b), null);
  return (
    <figure
      className="relative"
      aria-label={`Jam sibuk per hari, menurut ${metric === 'orders' ? 'jumlah pesanan' : 'penjualan'}`}
      onPointerLeave={() => setHover(null)}
    >
      <div className="overflow-x-auto">
        <table
          className={cn(
            'w-full table-fixed border-separate border-spacing-[2px] text-[11px]',
            !compact && 'min-w-[560px]',
          )}
        >
          <thead>
            <tr>
              <th className="w-9" aria-label="Hari" />
              {hours.map((h) => (
                <th key={h} scope="col" className="px-0 pb-1 text-center font-medium tabular-nums text-muted">
                  {compact ? (h % 3 === 0 ? h : '') : h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {order.map((d) => (
              <tr key={d}>
                <th scope="row" className="pr-1.5 text-left font-medium text-muted">
                  {WEEKDAYS_SHORT[d]}
                </th>
                {hours.map((h) => {
                  const c = at(d, h);
                  const v = val(c);
                  return (
                    <td key={h} className="p-0">
                      <button
                        type="button"
                        aria-label={`${WEEKDAYS[d]} ${hourLabel(h)}: ${c?.orders ?? 0} pesanan, ${rp(c?.sales ?? 0)}`}
                        className={cn(
                          'block w-full rounded-[3px] outline-none focus-visible:ring-2 focus-visible:ring-info',
                          compact ? 'h-5' : 'h-7',
                          hover && hover.weekday === d && hover.hour === h && 'ring-2 ring-text/60',
                        )}
                        style={{ background: shade(v, max) }}
                        onPointerEnter={() => setHover(c ?? { weekday: d, hour: h, orders: 0, sales: 0 })}
                        onFocus={() => setHover(c ?? { weekday: d, hour: h, orders: 0, sales: 0 })}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          Sepi
          {RAMP.slice(1).map((p) => (
            <span
              key={p}
              className="h-2.5 w-5 rounded-[2px]"
              style={{ background: `color-mix(in oklab, var(--chart-pos) ${p}%, var(--surface))` }}
              aria-hidden
            />
          ))}
          Ramai
        </span>
        {hover ? (
          <span className="tabular-nums text-text">
            <b>
              {WEEKDAYS[hover.weekday]} {hourLabel(hover.hour)}–{String(hover.hour).padStart(2, '0')}.59
            </b>{' '}
            · {hover.orders} pesanan · {rp(hover.sales)}
          </span>
        ) : peak && val(peak) > 0 ? (
          <span>
            Paling ramai:{' '}
            <b className="text-text">
              {WEEKDAYS[peak.weekday]} {hourLabel(peak.hour)}
            </b>{' '}
            ({peak.orders} pesanan)
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------- share bars: label · bar · value

export interface ShareItem {
  key: string;
  label: ReactNode;
  value: number;
  /** right-hand text; defaults to Rupiah */
  text?: ReactNode;
  sub?: ReactNode;
  href?: string;
}

/** Ranked horizontal bars from one baseline, one hue; the value is printed, so the bar is only a guide. */
export function ShareBars({
  items,
  max,
  label,
  emptyText = 'Belum ada data',
}: {
  items: ShareItem[];
  max?: number;
  label: string;
  emptyText?: string;
}) {
  const top = max ?? Math.max(0, ...items.map((i) => i.value));
  if (!items.length) return <p className="py-6 text-center text-sm text-muted">{emptyText}</p>;
  const notes = items.some((i) => i.sub);
  return (
    // One subgrid for every row: the right column is as wide as the widest value or note, so every track has the same length and the bars stay comparable.
    <ul aria-label={label} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2.5">
      {items.map((i) => (
        <li key={i.key} className="col-span-2 grid grid-cols-subgrid items-center gap-y-1">
          <span className="min-w-0 truncate text-sm font-medium">{i.label}</span>
          <span className="text-right text-sm font-semibold tabular-nums">{i.text ?? rp(i.value)}</span>
          <span className="block h-1.5 rounded-full bg-surface-2" aria-hidden>
            <span
              className="block h-full rounded-full"
              style={{
                width: `${top > 0 ? Math.max(1.5, (Math.max(0, i.value) / top) * 100) : 0}%`,
                background: 'var(--chart-pos)',
              }}
            />
          </span>
          {notes && <span className="text-right text-xs tabular-nums text-muted">{i.sub ?? ''}</span>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- columns by bucket (hours, weekdays, small sets)

export function Columns({
  points,
  label,
  height = 120,
  format = rp,
}: {
  points: { key: string; label: string; value: number; detail?: string }[];
  label: string;
  height?: number;
  format?: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...points.map((p) => p.value));
  const h = hover !== null ? points[hover] : null;
  return (
    <figure className="relative" aria-label={label} onPointerLeave={() => setHover(null)}>
      <div className="flex gap-2">
        <div
          className="relative w-11 shrink-0 text-right text-[11px] tabular-nums text-muted"
          style={{ height }}
          aria-hidden
        >
          {max > 0 && (
            <span className="absolute right-0 top-0 -translate-y-1/2">
              {format === rp ? compactRp(max) : max.toLocaleString('id-ID')}
            </span>
          )}
          <span className="absolute bottom-0 right-0 translate-y-1/2">0</span>
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          <div className="absolute inset-x-0 top-0 border-t border-border" aria-hidden />
          <div className="absolute inset-x-0 bottom-0 border-t border-edge" aria-hidden />
          <div role="group" aria-label={label} className="absolute inset-0 flex items-end">
            {points.map((p, i) => (
              <button
                key={p.key}
                type="button"
                className="group relative flex h-full min-w-0 flex-1 items-end justify-center px-[1px] outline-none"
                aria-label={`${p.label}: ${format(p.value)}${p.detail ? `, ${p.detail}` : ''}`}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              >
                <span
                  className={cn(
                    'block w-full max-w-7 rounded-t-[4px] transition-opacity group-focus-visible:ring-2 group-focus-visible:ring-info',
                    hover !== null && hover !== i && 'opacity-55',
                  )}
                  style={{
                    height: max ? Math.max(p.value ? 2 : 0, (p.value / max) * height) : 0,
                    background: 'var(--chart-pos)',
                  }}
                />
              </button>
            ))}
          </div>
          {h && hover !== null && (
            <Tip
              style={{
                left: `${((hover + 0.5) / points.length) * 100}%`,
                top: 0,
                transform: `translateX(${hover / points.length > 0.6 ? 'calc(-100% - 10px)' : '10px'})`,
              }}
            >
              <p className="text-sm font-bold tabular-nums">{format(h.value)}</p>
              <p className="text-muted">{h.label}</p>
              {h.detail && <p className="mt-0.5 tabular-nums">{h.detail}</p>}
            </Tip>
          )}
        </div>
      </div>
      <div className="ml-[52px] mt-1 flex text-[11px] tabular-nums text-muted" aria-hidden>
        {points.map((p, i) => (
          <span key={p.key} className="min-w-0 flex-1 truncate text-center">
            {points.length <= 8 || i % Math.ceil(points.length / 8) === 0 ? p.label : ''}
          </span>
        ))}
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- forecast: actual columns, then forecast columns with a range

export function ForecastChart({
  history,
  days,
  height = 180,
}: {
  history: { date: string; sales: number }[];
  days: { date: string; value: number; low: number; high: number; weekday: number }[];
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const bars = [
    ...history.map((h) => ({
      date: h.date,
      value: h.sales,
      low: null as number | null,
      high: null as number | null,
      f: false,
    })),
    ...days.map((d) => ({ date: d.date, value: d.value, low: d.low, high: d.high, f: true })),
  ];
  const max = Math.max(1, ...bars.map((b) => Math.max(b.value, b.high ?? 0)));
  const y = (v: number) => (v / max) * height;
  const split = history.length;
  const h = hover !== null ? bars[hover] : null;
  return (
    <figure
      className="relative"
      aria-label="Penjualan 4 minggu terakhir dan prakiraan"
      onPointerLeave={() => setHover(null)}
    >
      <div className="mb-3 flex flex-wrap gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-[2px]" style={{ background: 'var(--chart-pos)' }} aria-hidden />{' '}
          Penjualan aktual
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="h-2.5 w-3 rounded-[2px] border border-[var(--chart-pos)] bg-[repeating-linear-gradient(135deg,var(--chart-pos)_0_2px,transparent_2px_5px)]"
            aria-hidden
          />{' '}
          Prakiraan
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="relative h-3 w-3" aria-hidden>
            <span className="absolute inset-y-0 left-1/2 w-px bg-text" />
            <span className="absolute inset-x-0.5 top-0 h-px bg-text" />
            <span className="absolute inset-x-0.5 bottom-0 h-px bg-text" />
          </span>
          Rentang (terendah–tertinggi minggu-minggu sebelumnya)
        </span>
      </div>
      <div className="flex gap-2">
        <div
          className="relative w-12 shrink-0 text-right text-[11px] tabular-nums text-muted"
          style={{ height }}
          aria-hidden
        >
          <span className="absolute right-0 top-0 -translate-y-1/2">{compactRp(max)}</span>
          <span className="absolute bottom-0 right-0 translate-y-1/2">0</span>
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          <div className="absolute inset-x-0 top-0 border-t border-border" aria-hidden />
          <div className="absolute inset-x-0 bottom-0 border-t border-edge" aria-hidden />
          {split > 0 && split < bars.length && (
            <div
              className="absolute inset-y-[-8px] border-l border-dashed border-edge"
              style={{ left: `${(split / bars.length) * 100}%` }}
              aria-hidden
            >
              <span className="absolute -top-1 left-1.5 whitespace-nowrap text-[10px] font-semibold uppercase tracking-wide text-muted">
                Hari ini
              </span>
            </div>
          )}
          <div role="group" aria-label="Penjualan per hari" className="absolute inset-0 flex items-end">
            {bars.map((b, i) => (
              <button
                key={b.date}
                type="button"
                className="group relative flex h-full min-w-0 flex-1 items-end justify-center px-[1px] outline-none"
                aria-label={`${dayShort(b.date)}${b.f ? ' (prakiraan)' : ''}: ${rp(b.value)}${b.f ? `, rentang ${rp(b.low ?? 0)}–${rp(b.high ?? 0)}` : ''}`}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              >
                {b.f && b.high !== null && b.high > 0 && (
                  <span
                    className="absolute left-1/2 w-px -translate-x-1/2 bg-text/70"
                    style={{ bottom: y(b.low ?? 0), height: Math.max(1, y(b.high) - y(b.low ?? 0)) }}
                    aria-hidden
                  >
                    <span className="absolute -left-1 top-0 h-px w-[9px] bg-text/70" />
                    <span className="absolute -left-1 bottom-0 h-px w-[9px] bg-text/70" />
                  </span>
                )}
                <span
                  className={cn(
                    'block w-full max-w-5 rounded-t-[4px] transition-opacity group-focus-visible:ring-2 group-focus-visible:ring-info',
                    hover !== null && hover !== i && 'opacity-55',
                    b.f && 'border border-b-0 border-[var(--chart-pos)]',
                  )}
                  style={{
                    height: Math.max(b.value ? 2 : 0, y(b.value)),
                    background: b.f
                      ? 'repeating-linear-gradient(135deg, var(--chart-pos) 0 2px, transparent 2px 5px)'
                      : 'var(--chart-pos)',
                  }}
                />
              </button>
            ))}
          </div>
          {h && hover !== null && (
            <Tip
              style={{
                left: `${((hover + 0.5) / bars.length) * 100}%`,
                top: 0,
                transform: `translateX(${hover / bars.length > 0.6 ? 'calc(-100% - 10px)' : '10px'})`,
              }}
            >
              <p className="text-sm font-bold tabular-nums">{rp(h.value)}</p>
              <p className="text-muted">
                {WEEKDAYS[new Date(`${h.date}T12:00:00Z`).getUTCDay()]}, {dayShort(h.date)}{' '}
                {h.f ? '· prakiraan' : '· aktual'}
              </p>
              {h.f && (
                <p className="mt-0.5 tabular-nums">
                  Rentang {rp(h.low ?? 0)} – {rp(h.high ?? 0)}
                </p>
              )}
            </Tip>
          )}
        </div>
      </div>
      <div className="ml-14 mt-1 flex justify-between text-[11px] tabular-nums text-muted" aria-hidden>
        <span>{dayShort(bars[0]?.date ?? '')}</span>
        {split > 0 && <span>{dayShort(bars[split]?.date ?? bars[split - 1]!.date)}</span>}
        <span>{dayShort(bars.at(-1)?.date ?? '')}</span>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- menu engineering matrix

/**
 * Kasavana–Smith matrix. x: share of portions sold (popularity), y: gross profit per portion. The two threshold lines
 * split it into four classes; position carries the class, so the dots share one colour and the quadrants are labelled.
 */
export function MenuMatrix({
  items,
  popularity,
  margin,
  onPick,
  picked,
}: {
  items: MenuItem[];
  popularity: number;
  margin: number;
  onPick?: (id: string) => void;
  picked?: string | null;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const pts = items.filter((i) => i.class && i.unitMargin !== null);
  const W = 640;
  const H = 360;
  const pad = { l: 64, r: 16, t: 16, b: 40 };
  const maxX = Math.max(popularity * 2, ...pts.map((p) => p.share)) * 1.08;
  const maxY = Math.max(margin * 2, ...pts.map((p) => p.unitMargin!)) * 1.08;
  const minY = Math.min(0, ...pts.map((p) => p.unitMargin!));
  const x = (v: number) => pad.l + (v / maxX) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - ((v - minY) / (maxY - minY || 1)) * (H - pad.t - pad.b);
  const quad: [MenuClass, number, number, 'start' | 'end'][] = [
    ['puzzle', pad.l + 8, pad.t + 14, 'start'],
    ['star', W - pad.r - 8, pad.t + 14, 'end'],
    ['dog', pad.l + 8, H - pad.b - 10, 'start'],
    ['plowhorse', W - pad.r - 8, H - pad.b - 10, 'end'],
  ];
  const focus = pts.find((p) => p.productId === (hover ?? picked));
  // Direct labels where they fit: biggest sellers first, right of the dot, else left, above, below; the rest on hover.
  const labels = useMemo(() => {
    const placed: { x: number; y: number; w: number; h: number }[] = pts.map((p) => ({
      x: x(p.share) - 7,
      y: y(p.unitMargin!) - 7,
      w: 14,
      h: 14,
    }));
    const hit = (a: { x: number; y: number; w: number; h: number }) =>
      a.x < pad.l + 2 ||
      a.x + a.w > W - pad.r ||
      a.y < pad.t + 18 ||
      a.y + a.h > H - pad.b - 16 ||
      placed.some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h);
    const out = new Map<string, { x: number; y: number; anchor: 'start' | 'end' | 'middle' }>();
    for (const p of [...pts].sort((a, b) => b.sales - a.sales)) {
      const cx = x(p.share);
      const cy = y(p.unitMargin!);
      const w = p.name.length * 6 + 4;
      const tries: [
        number,
        number,
        'start' | 'end' | 'middle',
        { x: number; y: number; w: number; h: number },
      ][] = [
        [cx + 9, cy + 4, 'start', { x: cx + 8, y: cy - 7, w, h: 14 }],
        [cx - 9, cy + 4, 'end', { x: cx - 8 - w, y: cy - 7, w, h: 14 }],
        [cx, cy - 10, 'middle', { x: cx - w / 2, y: cy - 22, w, h: 14 }],
        [cx, cy + 18, 'middle', { x: cx - w / 2, y: cy + 6, w, h: 14 }],
      ];
      const ok = tries.find((t) => !hit(t[3]));
      if (ok) {
        placed.push(ok[3]);
        out.set(p.productId, { x: ok[0], y: ok[1], anchor: ok[2] });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, popularity, margin]);
  return (
    <figure className="relative" aria-label="Matriks menu engineering">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label="Sumbu datar: porsi terjual (bagian dari semua porsi). Sumbu tegak: laba kotor per porsi."
      >
        <rect
          x={x(popularity)}
          y={pad.t}
          width={W - pad.r - x(popularity)}
          height={y(margin) - pad.t}
          fill="var(--success-bg)"
          opacity={0.55}
        />
        <rect
          x={pad.l}
          y={y(margin)}
          width={x(popularity) - pad.l}
          height={H - pad.b - y(margin)}
          fill="var(--surface-2)"
          opacity={0.8}
        />
        {quad.map(([k, qx, qy, anchor]) => (
          <text
            key={k}
            x={qx}
            y={qy}
            textAnchor={anchor}
            className="fill-[var(--muted)] text-[11px] font-semibold uppercase tracking-wide"
          >
            {MENU_CLASS[k].label}
          </text>
        ))}
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="var(--edge)" />
        <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} stroke="var(--edge)" />
        <line
          x1={x(popularity)}
          x2={x(popularity)}
          y1={pad.t}
          y2={H - pad.b}
          stroke="var(--text)"
          strokeDasharray="4 4"
          opacity={0.45}
        />
        <line
          x1={pad.l}
          x2={W - pad.r}
          y1={y(margin)}
          y2={y(margin)}
          stroke="var(--text)"
          strokeDasharray="4 4"
          opacity={0.45}
        />
        <text x={x(popularity) + 4} y={H - pad.b + 14} className="fill-[var(--muted)] text-[10px]">
          batas laku {(popularity * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%
        </text>
        <text x={pad.l - 6} y={y(margin) - 4} textAnchor="end" className="fill-[var(--muted)] text-[10px]">
          {compactRp(margin)}
        </text>
        <text x={pad.l - 6} y={pad.t + 4} textAnchor="end" className="fill-[var(--muted)] text-[10px]">
          {compactRp(maxY)}
        </text>
        <text x={(W + pad.l) / 2} y={H - 8} textAnchor="middle" className="fill-[var(--muted)] text-[11px]">
          Porsi terjual (bagian dari semua porsi) →
        </text>
        <text
          x={14}
          y={(H - pad.b + pad.t) / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${(H - pad.b + pad.t) / 2})`}
          className="fill-[var(--muted)] text-[11px]"
        >
          Laba per porsi →
        </text>
        {pts.map((p) => {
          const on = p.productId === (hover ?? picked);
          return (
            <g
              key={p.productId}
              tabIndex={0}
              role="button"
              aria-label={`${p.name}: ${p.qty} porsi, laba ${rp(p.unitMargin!)} per porsi, ${MENU_CLASS[p.class!].label}`}
              onPointerEnter={() => setHover(p.productId)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(p.productId)}
              onBlur={() => setHover(null)}
              onClick={() => onPick?.(p.productId)}
              className="cursor-pointer outline-none"
            >
              <circle cx={x(p.share)} cy={y(p.unitMargin!)} r={14} fill="transparent" />
              <circle
                cx={x(p.share)}
                cy={y(p.unitMargin!)}
                r={on ? 7 : 5.5}
                fill="var(--chart-pos)"
                stroke="var(--surface)"
                strokeWidth={2}
              />
              {labels.has(p.productId) && (
                <text
                  x={labels.get(p.productId)!.x}
                  y={labels.get(p.productId)!.y}
                  textAnchor={labels.get(p.productId)!.anchor}
                  className={cn(
                    'text-[11px]',
                    on ? 'fill-[var(--text)] font-semibold' : 'fill-[var(--muted)]',
                  )}
                >
                  {p.name}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {focus && (
        <div
          className="pointer-events-none absolute right-3 top-3 rounded-md border border-border bg-raised px-3 py-2 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.14)]"
          role="status"
        >
          <p className="text-sm font-bold">{focus.name}</p>
          <p className="tabular-nums text-muted">
            {focus.qty} porsi · {rp(focus.unitMargin!)}/porsi · margin{' '}
            {focus.marginPct?.toLocaleString('id-ID')}%
          </p>
          <p className="mt-0.5 font-semibold">{MENU_CLASS[focus.class!].label}</p>
        </div>
      )}
    </figure>
  );
}
