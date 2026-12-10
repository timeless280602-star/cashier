'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface Tab {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  show?: boolean;
}

/** Workspace title row and the tab strip under it (same frame as the Stok workspace). */
export function Workspace({ title, description, aside, tabs, label, children }: { title: string; description: string; aside?: ReactNode; tabs: Tab[]; label: string; children: ReactNode }) {
  const path = usePathname();
  const visible = tabs.filter((t) => t.show !== false);
  const active = [...visible].sort((a, b) => b.href.length - a.href.length).find((t) => path === t.href || path.startsWith(t.href + '/'));
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="min-w-0">
          <h1 className="text-[26px] font-bold leading-tight md:text-[30px]">{title}</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">{description}</p>
        </div>
        {aside && <div className="flex flex-wrap items-center gap-2">{aside}</div>}
      </div>
      <nav aria-label={label} className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
        {visible.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active?.href === t.href ? 'page' : undefined}
            className={cn(
              '-mb-px flex min-h-11 shrink-0 items-center gap-2 border-b-[3px] px-3 text-sm font-semibold',
              active?.href === t.href ? 'border-copper text-text' : 'border-transparent text-muted hover:text-text',
            )}
          >
            <t.icon className="h-4 w-4" aria-hidden />
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
}

/** Segmented choice for short option sets (periods, filters). */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-md border border-border bg-raised p-0.5">
      {options.map(([k, l]) => (
        <button
          key={k}
          role="radio"
          aria-checked={value === k}
          onClick={() => onChange(k)}
          className={cn('h-9 rounded-[5px] px-3 text-sm font-semibold', value === k ? 'bg-shell text-shell-text' : 'text-muted hover:text-text')}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
