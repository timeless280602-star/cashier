'use client';
/**
 * Personal appearance: accent colour (any RGB), font size (Kecil/Sedang/Besar) and light/dark mode, per user.
 * The accent is never used raw: text-on-accent picks black or white by contrast, and the accent used as text is
 * darkened (light mode) or lightened (dark mode) until it reads at WCAG AA 4.5:1 on the page. Applied as CSS
 * variables on <html>; the last look is kept in localStorage so the next page load paints it before React runs.
 */
import { FONT_SCALE_FACTOR, type Appearance, type FontScale, type ThemeMode } from '@tenant-os/contracts';
import { useEffect } from 'react';

const STORE = 'tos-look';
const BG = { light: '#F2F0EB', dark: '#191E1B' };
export const DEFAULT_ACCENT = '#943F2D';
export const ACCENT_PRESETS = ['#943F2D', '#BB7053', '#B45309', '#1F5F4A', '#0F766E', '#1D4ED8', '#4338CA', '#86198F', '#BE123C', '#3F3F46'];

type RGB = [number, number, number];
export const hexToRgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
export const rgbToHex = ([r, g, b]: RGB) => `#${[r, g, b].map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = (h: string) => {
  const [r, g, b] = hexToRgb(h);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};
const mix = (h: string, to: string, t: number) => {
  const [a, b] = [hexToRgb(h), hexToRgb(to)];
  return rgbToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
};
/** Moves `c` toward black (or white) until it reaches `ratio` against `bg`. */
export function readable(c: string, bg: string, ratio = 4.5) {
  const toward = luminance(bg) > 0.4 ? '#000000' : '#FFFFFF';
  for (let t = 0; t <= 1; t += 0.04) {
    const v = mix(c, toward, t);
    if (contrast(v, bg) >= ratio) return v;
  }
  return toward;
}

/** CSS variables for an accent in a mode. */
export function accentVars(accent: string, dark: boolean): Record<string, string> {
  const bg = dark ? BG.dark : BG.light;
  // a button: fill must stand off the page (3:1), its label must read on the fill (4.5:1)
  const fill = readable(accent, bg, 3);
  const ink = contrast(fill, '#FFFFFF') >= contrast(fill, '#1E1410') ? '#FFFFFF' : '#1E1410';
  const hover = mix(fill, dark ? '#FFFFFF' : '#000000', 0.14);
  return {
    '--primary': fill,
    '--primary-hover': hover,
    '--primary-ink': ink,
    '--primary-text': readable(accent, bg, 4.5),
    '--copper': accent,
    '--select': `color-mix(in srgb, ${accent} ${dark ? 22 : 12}%, transparent)`,
  };
}

export interface Look {
  accent: string | null;
  fontScale: FontScale;
  mode: ThemeMode;
}
export function resolveLook(a: Appearance | undefined, brand?: string | null): Look {
  return { accent: a?.accent ?? brand ?? null, fontScale: a?.fontScale ?? 'md', mode: a?.mode ?? 'light' };
}
const isDark = (m: ThemeMode) => m === 'dark' || (m === 'system' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
const ACCENT_KEYS = ['--primary', '--primary-hover', '--primary-ink', '--primary-text', '--copper', '--select'];

export function applyLook(l: Look) {
  const root = document.documentElement;
  const dark = isDark(l.mode);
  root.classList.toggle('dark', dark);
  root.style.setProperty('--fs', String(FONT_SCALE_FACTOR[l.fontScale]));
  const vars = l.accent && l.accent.toUpperCase() !== DEFAULT_ACCENT ? accentVars(l.accent, dark) : null;
  for (const k of ACCENT_KEYS) root.style.removeProperty(k);
  if (vars) for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...l, dark, vars }));
    localStorage.setItem('tos-theme', dark ? 'dark' : 'light');
  } catch {
    /* private mode */
  }
}
export function storedLook(): Look | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    return v ? { accent: v.accent ?? null, fontScale: v.fontScale ?? 'md', mode: v.mode ?? 'light' } : null;
  } catch {
    return null;
  }
}

/** Applies the signed-in user's appearance (or the business colour) whenever it changes. */
export function useLook(appearance: Appearance | undefined, brand: string | null | undefined, ready: boolean) {
  const key = JSON.stringify([appearance ?? null, brand ?? null]);
  useEffect(() => {
    if (!ready) return;
    const l = resolveLook(appearance, brand);
    applyLook(l);
    if (l.mode !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyLook(l);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
}

/** Colours in an image (the business logo), most characteristic first; mirrors the server's palette(). */
export async function imagePalette(url: string): Promise<string[]> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  const s = Math.min(1, 48 / Math.max(img.width, img.height));
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < d.length; i += 4) {
    const [r, gg, b, a] = [d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!];
    if (a < 128 || Math.min(r, gg, b) > 236) continue;
    const k = ((r >> 4) << 8) | ((gg >> 4) << 4) | (b >> 4);
    const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += gg;
    e.b += b;
    buckets.set(k, e);
  }
  const cands = [...buckets.values()]
    .map((e) => {
      const rgb: RGB = [e.r / e.n, e.g / e.n, e.b / e.n];
      return { rgb, score: e.n * (0.35 + (Math.max(...rgb) - Math.min(...rgb)) / 255) };
    })
    .sort((x, y) => y.score - x.score);
  const out: RGB[] = [];
  for (const c2 of cands) {
    if (out.some((p) => Math.hypot(p[0] - c2.rgb[0], p[1] - c2.rgb[1], p[2] - c2.rgb[2]) < 48)) continue;
    out.push(c2.rgb);
    if (out.length === 5) break;
  }
  return out.map(rgbToHex);
}
