'use client';
import { useQueryClient } from '@tanstack/react-query';
import { FONT_SCALE_LABEL, FONT_SCALES, type Appearance, type FontScale, type ThemeMode } from '@tenant-os/contracts';
import { Check, Monitor, Moon, RotateCcw, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { ACCENT_PRESETS, applyLook, contrast, hexToRgb, imagePalette, readable, resolveLook, rgbToHex } from '@/lib/appearance';
import { cn } from '@/lib/utils';

const HEX = /^#[0-9A-Fa-f]{6}$/;

/**
 * Tampilan: the person's own accent colour (business colour, logo colours, presets or any RGB), font size and
 * light/dark. Changes preview live on the whole screen; Simpan stores them on the account (every device), Batal
 * puts the previous look back.
 */
export function AppearancePanel({ initial, brand, logoUrl, onDone }: { initial: Appearance | undefined; brand: string | null; logoUrl?: string | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [accent, setAccent] = useState<string | null>(initial?.accent ?? null);
  const [fontScale, setFontScale] = useState<FontScale>(initial?.fontScale ?? 'md');
  const [mode, setMode] = useState<ThemeMode>(initial?.mode ?? 'light');
  const [hex, setHex] = useState((initial?.accent ?? brand ?? '#943F2D').toUpperCase());
  const [logo, setLogo] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const saved = useRef(false);
  const shown = (accent ?? brand ?? '#943F2D').toUpperCase();
  const rgb = hexToRgb(shown);

  useEffect(() => {
    if (logoUrl) imagePalette(logoUrl).then(setLogo).catch(() => setLogo([]));
  }, [logoUrl]);
  useEffect(() => applyLook(resolveLook({ accent, fontScale, mode }, brand)), [accent, fontScale, mode, brand]);
  // closing without saving restores the look the person had
  useEffect(
    () => () => {
      if (!saved.current) applyLook(resolveLook(initial, brand));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const pick = (c: string | null) => {
    setAccent(c);
    setHex((c ?? brand ?? '#943F2D').toUpperCase());
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.patch('/auth/me/preferences', { appearance: { accent, fontScale, mode } });
      saved.current = true;
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success('Tampilan disimpan untuk akun Anda');
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan');
    } finally {
      setBusy(false);
    }
  };
  const fill = readable(shown, mode === 'dark' ? '#191E1B' : '#F2F0EB', 3);
  const adjusted = fill !== shown;

  const Swatch = ({ c, label }: { c: string | null; label: string }) => {
    const v = (c ?? brand ?? '#943F2D').toUpperCase();
    const on = accent === c || (c !== null && accent?.toUpperCase() === v);
    return (
      <button type="button" onClick={() => pick(c)} aria-pressed={on} aria-label={label} title={label} className={cn('relative grid h-9 w-9 place-items-center rounded-full border-2 transition', on ? 'border-text' : 'border-transparent hover:scale-105')} style={{ background: v }}>
        {on && <Check className="h-4 w-4" style={{ color: contrast(v, '#FFFFFF') >= contrast(v, '#1E1410') ? '#fff' : '#1E1410' }} aria-hidden />}
      </button>
    );
  };

  return (
    <div className="grid gap-6" data-testid="appearance-panel">
      <section className="grid gap-3">
        <h3 className="text-sm font-bold">Warna aksen</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Swatch c={null} label="Ikuti warna bisnis" />
          <span className="text-xs text-muted">Warna bisnis</span>
          {logo.length > 0 && <span className="mx-1 h-6 w-px bg-border" aria-hidden />}
          {logo.map((c) => <Swatch key={c} c={c} label={`Dari logo ${c}`} />)}
          {logo.length > 0 && <span className="text-xs text-muted">dari logo</span>}
        </div>
        <div className="flex flex-wrap gap-2">{ACCENT_PRESETS.map((c) => <Swatch key={c} c={c} label={`Warna ${c}`} />)}</div>
        <div className="grid gap-3 rounded-lg border border-border bg-surface-2 p-3 sm:grid-cols-[auto_1fr]">
          <div className="flex items-center gap-2">
            <input type="color" aria-label="Pilih warna bebas" value={shown.toLowerCase()} onChange={(e) => pick(e.target.value.toUpperCase())} className="h-12 w-14 cursor-pointer rounded-md border border-border bg-transparent" data-testid="accent-picker" />
            <input
              aria-label="Kode warna"
              value={hex}
              onChange={(e) => {
                const v = e.target.value.trim().toUpperCase();
                setHex(v);
                if (HEX.test(v)) setAccent(v);
              }}
              className="h-10 w-28 rounded-md border border-border bg-surface px-2 font-mono text-sm"
              data-testid="accent-hex"
            />
          </div>
          <div className="grid gap-1.5">
            {(['R', 'G', 'B'] as const).map((ch, i) => (
              <label key={ch} className="grid grid-cols-[14px_1fr_32px] items-center gap-2 text-xs font-semibold">
                <span>{ch}</span>
                <input
                  type="range"
                  min={0}
                  max={255}
                  value={rgb[i]}
                  aria-label={`Kanal ${ch}`}
                  onChange={(e) => {
                    const n = [...rgb] as [number, number, number];
                    n[i] = Number(e.target.value);
                    pick(rgbToHex(n));
                  }}
                  style={{ accentColor: ['#d33', '#2a2', '#36f'][i] }}
                />
                <span className="text-right tabular-nums text-muted">{rgb[i]}</span>
              </label>
            ))}
          </div>
        </div>
        {adjusted && <p className="text-xs text-muted">Warna ini terlalu terang/gelap untuk tombol, jadi dipakai versi yang sedikit disesuaikan agar teks tetap terbaca.</p>}
      </section>

      <section className="grid gap-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-bold">Ukuran tulisan</h3>
          <span className="text-sm font-semibold" data-testid="font-scale-label">{FONT_SCALE_LABEL[fontScale]}</span>
        </div>
        <input type="range" min={0} max={2} step={1} value={FONT_SCALES.indexOf(fontScale)} onChange={(e) => setFontScale(FONT_SCALES[Number(e.target.value)]!)} aria-label="Ukuran tulisan" aria-valuetext={FONT_SCALE_LABEL[fontScale]} style={{ accentColor: 'var(--primary)' }} data-testid="font-scale" />
        <div className="flex justify-between text-xs text-muted" aria-hidden>
          <span style={{ fontSize: 12 }}>Kecil</span><span style={{ fontSize: 14 }}>Sedang</span><span style={{ fontSize: 16 }}>Besar</span>
        </div>
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-bold">Mode</h3>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Mode tampilan">
          {([['light', 'Terang', Sun], ['dark', 'Gelap', Moon], ['system', 'Ikuti sistem', Monitor]] as const).map(([k, label, Icon]) => (
            <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setMode(k)} className={cn('flex items-center justify-center gap-2 rounded-md border px-3 py-2.5 text-sm font-semibold', mode === k ? 'border-primary bg-primary text-primary-ink' : 'border-border bg-surface hover:bg-surface-2')}>
              <Icon className="h-4 w-4" aria-hidden />{label}
            </button>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <button type="button" onClick={() => { pick(null); setFontScale('md'); setMode('light'); }} className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-semibold text-muted hover:bg-surface-2">
          <RotateCcw className="h-4 w-4" aria-hidden />Kembalikan default
        </button>
        <span className="flex-1" />
        <button type="button" onClick={onDone} className="rounded-md border border-border px-4 py-2 text-sm font-semibold hover:bg-surface-2">Batal</button>
        <button type="button" disabled={busy} onClick={save} className="rounded-md bg-primary px-4 py-2 text-sm font-bold text-primary-ink hover:bg-primary-hover disabled:opacity-60" data-testid="appearance-save">
          {busy ? 'Menyimpan…' : 'Simpan tampilan'}
        </button>
      </div>
    </div>
  );
}
