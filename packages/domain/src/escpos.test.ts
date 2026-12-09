import { describe, expect, it } from 'vitest';
import { drawerKickBytes, encodeEscPos, ESCPOS, row, slipText, toPrintable, wrap, type SlipLine } from './escpos';

const hex = (b: Uint8Array | readonly number[]) => Array.from(b, (n) => n.toString(16).padStart(2, '0')).join(' ');
const has = (b: Uint8Array, seq: readonly number[]) => hex(b).includes(hex(seq));
const count = (b: Uint8Array, seq: readonly number[]) => hex(b).split(hex(seq)).length - 1;

describe('ESC/POS slips', () => {
  it('reduces text to printable ASCII', () => {
    expect(toPrintable('Café Crème “Spesial” 2× – ½ porsi · siap…')).toBe('Cafe Creme "Spesial" 2x - 1/2 porsi - siap...');
    expect(toPrintable('Es teh 🧋 manis')).toBe('Es teh manis');
    expect(toPrintable('−Rp5.000')).toBe('-Rp5.000');
    expect(toPrintable('Rp 25.000')).toBe('Rp 25.000');
  });

  it('wraps by word and breaks words longer than a line', () => {
    expect(wrap('Nasi goreng kampung spesial telur', 12)).toEqual(['Nasi goreng', 'kampung', 'spesial', 'telur']);
    expect(wrap('ABCDEFGHIJKLMNOP', 6)).toEqual(['ABCDEF', 'GHIJKL', 'MNOP']);
    expect(wrap('', 10)).toEqual(['']);
  });

  it('puts the amount flush right and never cuts it', () => {
    expect(row('Subtotal', 'Rp25.000', 32)).toEqual(['Subtotal                Rp25.000']);
    expect(row('Subtotal', 'Rp25.000', 32)[0]).toHaveLength(32);
    const long = row('2x Kopi Susu Gula Aren Ekstra Shot Oat Milk', 'Rp1.250.000', 32);
    expect(long.every((l) => l.length <= 32)).toBe(true);
    expect(long.at(-1)!.endsWith('Rp1.250.000')).toBe(true);
    expect(row('Total', 'Rp25.000', 48)[0]).toHaveLength(48);
  });

  it('lays out 58 mm and 80 mm slips column for column', () => {
    const lines: SlipLine[] = [
      { t: 'text', text: 'Kopi Senja', align: 'center', bold: true },
      { t: 'hr' },
      { t: 'row', left: '1x Kopi Susu', right: 'Rp22.000' },
      { t: 'row', left: 'TOTAL', right: 'Rp22.000', big: true },
    ];
    const t32 = slipText(lines, 32).split('\n');
    expect(t32[0]).toBe('           Kopi Senja');
    expect(t32[1]).toBe('-'.repeat(32));
    expect(t32[2]).toBe('1x Kopi Susu            Rp22.000');
    expect(t32[3]).toBe('TOTAL   Rp22.000'); // 16 double-width cells
    const t48 = slipText(lines, 48).split('\n');
    expect(t48[1]).toBe('-'.repeat(48));
    expect(t48[3]).toHaveLength(24);
  });

  it('encodes init, alignment, bold, size, cut and the drawer pulse', () => {
    const b = encodeEscPos(
      [
        { t: 'text', text: 'TENANT OS', align: 'center', bold: true },
        { t: 'row', left: 'TOTAL', right: 'Rp22.000', big: true },
        { t: 'cut' },
        { t: 'text', text: 'BAR', tall: true },
      ],
      { columns: 32, kick: true },
    );
    expect(hex(b.slice(0, 2))).toBe('1b 40'); // ESC @ first
    expect(has(b, ESCPOS.align('center'))).toBe(true);
    expect(has(b, ESCPOS.bold(true))).toBe(true);
    expect(has(b, ESCPOS.size(2, 2))).toBe(true);
    expect(has(b, ESCPOS.size(1, 2))).toBe(true);
    expect(has(b, [0x1b, 0x70, 0x00, 0x19, 0xfa])).toBe(true);
    expect(count(b, ESCPOS.cut)).toBe(2); // between tickets and at the end
    expect(new TextDecoder().decode(b)).toContain('TENANT OS\n');
    expect(Array.from(b).every((n) => n < 0x100)).toBe(true);
  });

  it('only sends ASCII text bytes and can skip the cut', () => {
    const b = encodeEscPos([{ t: 'text', text: 'Teh 🧋 “manis”' }], { columns: 48, cut: false });
    expect(has(b, ESCPOS.cut)).toBe(false);
    expect(new TextDecoder().decode(b)).toContain('Teh "manis"\n');
  });

  it('opens the drawer on its own', () => {
    expect(hex(drawerKickBytes())).toBe('1b 40 1b 70 00 19 fa');
  });
});
