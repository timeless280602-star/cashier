'use client';
import type { Me } from '@/lib/api';

export function OutletPicker({ me, allOutlets, outletIds, onChange, error }: {
  me: Me;
  allOutlets: boolean;
  outletIds: string[];
  onChange: (v: { allOutlets: boolean; outletIds: string[] }) => void;
  error?: string;
}) {
  const outlets = me.tenant?.outlets ?? [];
  const canAll = !!me.tenant?.allOutlets;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-semibold">Akses outlet</legend>
      {canAll && (
        <label className="flex min-h-10 items-center gap-3 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={allOutlets} onChange={(e) => onChange({ allOutlets: e.target.checked, outletIds })} />
          Semua outlet, termasuk outlet baru
        </label>
      )}
      {!allOutlets && (
        <div className="grid gap-1 sm:grid-cols-2">
          {outlets.map((o) => (
            <label key={o.id} className="flex min-h-10 items-center gap-3 rounded-lg border border-border px-3 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--primary)]"
                checked={outletIds.includes(o.id)}
                onChange={(e) => onChange({ allOutlets, outletIds: e.target.checked ? [...outletIds, o.id] : outletIds.filter((x) => x !== o.id) })}
              />
              {o.name} <span className="ml-auto font-mono text-xs text-muted">{o.code}</span>
            </label>
          ))}
        </div>
      )}
      {error && <p className="text-sm text-primary-text" role="alert">{error}</p>}
    </fieldset>
  );
}
