/**
 * Phase 8: thermal receipt printing. A slip is a list of lines; the same list renders as plain text (preview, tests)
 * and encodes to ESC/POS bytes for 58 mm (32 columns) and 80 mm (48 columns) printers.
 *
 * Text is reduced to printable ASCII: cheap printers disagree on code pages, so "é" prints as "e", "×" as "x" and
 * "Rp" amounts never depend on a glyph the printer may lack.
 */

export type SlipAlign = 'left' | 'center' | 'right';
export type SlipLine =
  | { t: 'text'; text: string; align?: SlipAlign; bold?: boolean; /** double width and height */ big?: boolean; /** double height only */ tall?: boolean }
  | { t: 'row'; left: string; right: string; bold?: boolean; big?: boolean }
  | { t: 'hr'; char?: string }
  | { t: 'feed'; n?: number }
  /** a cut between tickets on the same strip (kitchen tickets per station) */
  | { t: 'cut' };

export interface EscPosOptions {
  columns: 32 | 48 | number;
  /** paper cut at the end (default true) */
  cut?: boolean;
  /** pulse the cash drawer (ESC p 0 25 250) before printing */
  kick?: boolean;
  /** blank lines before the cut, so the last line clears the tear bar (default 3) */
  tail?: number;
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** ESC/POS commands, exported for tests and for "open drawer" without a slip. */
export const ESCPOS = {
  init: [ESC, 0x40],
  /** character code table 0 = PC437 (we only send ASCII, but some printers boot in a Chinese mode) */
  codePage: [ESC, 0x74, 0x00],
  /** cancel Kanji/Chinese character mode (FS .) so ASCII prints single-byte on Chinese firmware */
  noKanji: [0x1c, 0x2e],
  align: (a: SlipAlign) => [ESC, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0],
  bold: (on: boolean) => [ESC, 0x45, on ? 1 : 0],
  /** GS ! n: width multiplier in the high nibble, height in the low nibble (0 = ×1) */
  size: (w: 1 | 2, h: 1 | 2) => [GS, 0x21, ((w - 1) << 4) | (h - 1)],
  feed: (n: number) => [ESC, 0x64, Math.max(0, Math.min(255, n))],
  /** GS V 66 n: feed n dots then partial cut */
  cut: [GS, 0x56, 0x42, 0x00],
  /** ESC p m t1 t2: pin 2, on 25×2 ms, off 250×2 ms */
  kick: [ESC, 0x70, 0x00, 0x19, 0xfa],
} as const;

const MAP: Record<string, string> = {
  '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '‚': "'", '«': '<<', '»': '>>',
  '–': '-', '—': '-', '−': '-', '‐': '-', '‑': '-', '×': 'x', '·': '-', '•': '*', '…': '...',
  '⁄': '/', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '°': 'o', '½': '1/2', '¼': '1/4', '¾': '3/4', '™': '(TM)', '®': '(R)', '©': '(C)',
  'ß': 'ss', 'æ': 'ae', 'Æ': 'AE', 'ø': 'o', 'Ø': 'O', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D',
  ' ': ' ', ' ': ' ', ' ': ' ', '\t': ' ',
};

/** Printable ASCII only: accents dropped, common symbols spelled out, anything else (emoji, CJK) removed. */
export function toPrintable(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFKD')) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x20 && c < 0x7f) out += ch;
    else if (MAP[ch] !== undefined) out += MAP[ch];
    else if (c >= 0x300 && c < 0x370) continue; // combining accents left by NFKD
    else if (ch === '\n') out += '\n';
  }
  return out.replace(/ {2,}/g, ' ');
}

/** Word wrap to `width` columns; a word longer than a line is broken. */
export function wrap(text: string, width: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const out: string[] = [];
  for (const para of toPrintable(text).split('\n')) {
    let line = '';
    for (let word of para.split(' ').filter(Boolean)) {
      while (word.length > w) {
        if (line) {
          out.push(line);
          line = '';
        }
        out.push(word.slice(0, w));
        word = word.slice(w);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= w) line += ` ${word}`;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Left text and right-aligned text on one line. When both do not fit, the left side wraps and the right side goes
 * on the last line (an amount is never cut).
 */
export function row(left: string, right: string, width: number): string[] {
  const r = toPrintable(right).trim().slice(0, width);
  const room = width - r.length - (r ? 1 : 0);
  const lines = wrap(left, Math.max(1, room));
  const last = lines.pop() ?? '';
  if (last.length > room) return [...lines, last, ' '.repeat(width - r.length) + r];
  return [...lines, last + ' '.repeat(width - last.length - r.length) + r];
}

function align(s: string, a: SlipAlign | undefined, width: number): string {
  const pad = width - s.length;
  if (pad <= 0 || !a || a === 'left') return s;
  if (a === 'right') return ' '.repeat(pad) + s;
  return ' '.repeat(Math.floor(pad / 2)) + s;
}

/** The slip as plain text, column for column what the printer prints (big lines take two cells per letter). */
export function slipText(lines: readonly SlipLine[], columns: number): string {
  const out: string[] = [];
  for (const l of lines) {
    if (l.t === 'hr') out.push((l.char ?? '-').repeat(columns));
    else if (l.t === 'feed') for (let i = 0; i < (l.n ?? 1); i++) out.push('');
    else if (l.t === 'cut') out.push('~'.repeat(columns));
    else {
      const w = 'big' in l && l.big ? Math.floor(columns / 2) : columns;
      const rows = l.t === 'row' ? row(l.left, l.right, w) : wrap(l.text, w).map((s) => align(s, l.align, w));
      out.push(...rows);
    }
  }
  return out.join('\n');
}

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 0x7f);

/** ESC/POS bytes for a slip. */
export function encodeEscPos(lines: readonly SlipLine[], o: EscPosOptions): Uint8Array {
  const cols = Math.max(16, Math.floor(o.columns));
  const b: number[] = [...ESCPOS.init, ...ESCPOS.noKanji, ...ESCPOS.codePage];
  if (o.kick) b.push(...ESCPOS.kick);
  const tail = o.tail ?? 3;
  for (const l of lines) {
    if (l.t === 'hr') {
      b.push(...ESCPOS.align('left'), ...ascii((l.char ?? '-').repeat(cols)), LF);
    } else if (l.t === 'feed') {
      b.push(...ESCPOS.feed(l.n ?? 1));
    } else if (l.t === 'cut') {
      b.push(...ESCPOS.feed(tail), ...ESCPOS.cut, ...ESCPOS.init, ...ESCPOS.noKanji, ...ESCPOS.codePage);
    } else {
      const big = !!l.big;
      const tall = l.t === 'text' && !!l.tall;
      const w = big ? Math.floor(cols / 2) : cols;
      const rows = l.t === 'row' ? row(l.left, l.right, w) : wrap(l.text, w);
      // rows are padded by us; the printer's own alignment only applies to centered/right text
      b.push(...ESCPOS.align(l.t === 'text' ? (l.align ?? 'left') : 'left'), ...ESCPOS.bold(!!l.bold), ...ESCPOS.size(big ? 2 : 1, big || tall ? 2 : 1));
      for (const r of rows) b.push(...ascii(r), LF);
      b.push(...ESCPOS.bold(false), ...ESCPOS.size(1, 1));
    }
  }
  b.push(...ESCPOS.align('left'));
  if (o.cut !== false) b.push(...ESCPOS.feed(tail), ...ESCPOS.cut);
  return Uint8Array.from(b);
}

/** Just the drawer pulse (manual "open drawer"), with an init so a half-sent job cannot swallow it. */
export function drawerKickBytes(): Uint8Array {
  return Uint8Array.from([...ESCPOS.init, ...ESCPOS.kick]);
}
