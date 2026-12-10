'use client';
import { Download, FileSpreadsheet, FileText, Loader2, Sheet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { downloadExport, EXPORT_FORMATS, type ExportFormat } from '@/lib/insight';
import { can, useMe } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const ICON = { xlsx: FileSpreadsheet, csv: Sheet, pdf: FileText } as const;

/**
 * "Ekspor" with the three formats. The file is built by the server from the same filters as the screen, so what
 * is downloaded is what is shown; every export is written to the audit log.
 */
export function ExportMenu({
  params,
  disabled,
  label = 'Ekspor',
  align = 'end',
}: {
  params: Record<string, string | number | undefined>;
  disabled?: boolean;
  label?: string;
  align?: 'start' | 'end';
}) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!can(me.data, 'data.export')) return null;
  const run = async (format: ExportFormat) => {
    setBusy(format);
    try {
      const name = await downloadExport({ ...params, format });
      toast.success(`${name} diunduh`);
      setOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Ekspor gagal');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div ref={box} className="relative">
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Download className="h-4 w-4" aria-hidden /> {label}
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Format ekspor"
          className={cn(
            'absolute z-30 mt-1.5 w-64 rounded-md border border-border bg-raised p-1 shadow-[0_12px_32px_rgba(0,0,0,0.16)]',
            align === 'end' ? 'right-0' : 'left-0',
          )}
        >
          {EXPORT_FORMATS.map(([f, name, hint]) => {
            const Icon = ICON[f];
            return (
              <button
                key={f}
                role="menuitem"
                type="button"
                disabled={busy !== null}
                onClick={() => void run(f)}
                className="flex w-full items-start gap-3 rounded-[5px] px-3 py-2.5 text-left hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none disabled:opacity-60"
              >
                {busy === f ? (
                  <Loader2 className="mt-0.5 h-4 w-4 animate-spin text-muted" aria-hidden />
                ) : (
                  <Icon className="mt-0.5 h-4 w-4 text-muted" aria-hidden />
                )}
                <span>
                  <span className="block text-sm font-semibold">{name}</span>
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </button>
            );
          })}
          <p className="border-t border-border px-3 pb-1.5 pt-2 text-[11px] text-muted">
            Mengikuti periode dan filter yang sedang dipilih.
          </p>
        </div>
      )}
    </div>
  );
}
