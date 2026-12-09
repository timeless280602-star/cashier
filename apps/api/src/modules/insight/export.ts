import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import PDFDocument from 'pdfkit';

/**
 * One table model, three files. Every export (analytics and finance reports) is built as sheets of typed
 * columns; CSV, Excel and PDF render the same rows, so a file always matches the screen and its filters.
 */
export type ColKind = 'text' | 'int' | 'num' | 'money' | 'pct' | 'date';
export type Cell = string | number | null;
export interface Column {
  key: string;
  label: string;
  kind: ColKind;
  /** relative width for PDF/Excel; text defaults to 2, numbers to 1 */
  width?: number;
}
export interface Sheet {
  name: string;
  columns: Column[];
  rows: Record<string, Cell>[];
  totals?: Record<string, Cell>;
  notes?: string[];
}
export interface ExportDoc {
  /** file name without extension */
  filename: string;
  title: string;
  business: string;
  /** period and filters in words, printed under the title and stored in the file's properties */
  subtitle: string;
  generatedAt: Date;
  generatedBy: string;
  timezone: string;
  sheets: Sheet[];
}
export interface ExportFile {
  body: Buffer;
  contentType: string;
  filename: string;
}

export function render(doc: ExportDoc, format: 'csv' | 'xlsx' | 'pdf'): Promise<ExportFile> | ExportFile {
  if (format === 'csv')
    return { body: toCsv(doc), contentType: 'text/csv; charset=utf-8', filename: `${doc.filename}.csv` };
  if (format === 'xlsx')
    return {
      body: toXlsx(doc),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `${doc.filename}.xlsx`,
    };
  return toPdf(doc).then((body) => ({
    body,
    contentType: 'application/pdf',
    filename: `${doc.filename}.pdf`,
  }));
}

// ------------------------------------------------------------------ CSV

/** Formula injection guard: text that a spreadsheet would run as a formula is prefixed with a quote. */
const safeText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const csvCell = (v: Cell, kind: ColKind) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? String(v) : kind === 'text' ? safeText(v) : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(doc: ExportDoc): Buffer {
  const out: string[] = [];
  const many = doc.sheets.length > 1;
  doc.sheets.forEach((sh, i) => {
    if (i > 0) out.push('');
    if (many) out.push(csvCell(sh.name, 'text'));
    out.push(sh.columns.map((c) => csvCell(c.label, 'text')).join(','));
    for (const r of sh.rows) out.push(sh.columns.map((c) => csvCell(r[c.key] ?? null, c.kind)).join(','));
    if (sh.totals) out.push(sh.columns.map((c) => csvCell(sh.totals![c.key] ?? null, c.kind)).join(','));
  });
  // BOM so Excel opens UTF-8 (Rp, en dash) correctly; CRLF per RFC 4180
  return Buffer.from(`﻿${out.join('\r\n')}\r\n`, 'utf8');
}

// ------------------------------------------------------------------ XLSX (SpreadsheetML written by hand, zipped with fflate)

const xml = (s: string) =>
  s
    .replace(
      /[<>&"']/g,
      (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!,
    )
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const sheetName = (s: string, used: Set<string>) => {
  let base =
    s
      .replace(/[[\]:*?/\\]/g, ' ')
      .slice(0, 31)
      .trim() || 'Sheet';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 28)} ${i}`;
  used.add(name.toLowerCase());
  return name;
};
/** Excel date serial (1900 system) of YYYY-MM-DD */
const serial = (ymd: string) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86_400_000) + 25_569;

// style ids in styles.xml cellXfs
const ST = {
  text: 0,
  title: 1,
  sub: 2,
  head: 3,
  int: 4,
  money: 5,
  pct: 6,
  date: 7,
  num: 8,
  totText: 9,
  totInt: 10,
  totMoney: 11,
  totPct: 12,
  totNum: 13,
} as const;
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4"><numFmt numFmtId="164" formatCode="&quot;Rp&quot;#,##0;-&quot;Rp&quot;#,##0"/><numFmt numFmtId="165" formatCode="0.0&quot;%&quot;"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd"/><numFmt numFmtId="167" formatCode="#,##0.###"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF6B6560"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDE8E1"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FF8A847C"/></top><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="14">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="3" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="164" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="165" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="167" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function cellXml(ref: string, v: Cell, kind: ColKind, total: boolean): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v) && kind !== 'text') {
    const s = total
      ? {
          int: ST.totInt,
          money: ST.totMoney,
          pct: ST.totPct,
          num: ST.totNum,
          date: ST.totText,
          text: ST.totText,
        }[kind]
      : { int: ST.int, money: ST.money, pct: ST.pct, num: ST.num, date: ST.date, text: ST.text }[kind];
    return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
  }
  if (kind === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))
    return `<c r="${ref}" s="${total ? ST.totText : ST.date}"><v>${serial(v)}</v></c>`;
  return `<c r="${ref}" t="inlineStr" s="${total ? ST.totText : ST.text}"><is><t xml:space="preserve">${xml(String(v))}</t></is></c>`;
}

function sheetXml(doc: ExportDoc, sh: Sheet): string {
  const cols = sh.columns;
  const rows: string[] = [];
  let r = 0;
  const row = (cells: string, extra = '') => {
    r++;
    rows.push(`<row r="${r}"${extra}>${cells.replace(/\{r\}/g, String(r))}</row>`);
  };
  row(
    `<c r="A{r}" t="inlineStr" s="${ST.title}"><is><t>${xml(`${doc.title} · ${sh.name}`)}</t></is></c>`,
    ' ht="20" customHeight="1"',
  );
  row(
    `<c r="A{r}" t="inlineStr" s="${ST.sub}"><is><t>${xml(`${doc.business} · ${doc.subtitle}`)}</t></is></c>`,
  );
  row(
    `<c r="A{r}" t="inlineStr" s="${ST.sub}"><is><t>${xml(`Dibuat ${stamp(doc)} oleh ${doc.generatedBy} · TENANT OS`)}</t></is></c>`,
  );
  const headRow = r + 1;
  row(
    cols
      .map(
        (c, i) => `<c r="${colName(i)}{r}" t="inlineStr" s="${ST.head}"><is><t>${xml(c.label)}</t></is></c>`,
      )
      .join(''),
  );
  for (const x of sh.rows)
    row(cols.map((c, i) => cellXml(`${colName(i)}${r + 1}`, x[c.key] ?? null, c.kind, false)).join(''));
  const lastData = r;
  if (sh.totals)
    row(
      cols.map((c, i) => cellXml(`${colName(i)}${r + 1}`, sh.totals![c.key] ?? null, c.kind, true)).join(''),
    );
  for (const n of sh.notes ?? [])
    row(`<c r="A{r}" t="inlineStr" s="${ST.sub}"><is><t>${xml(n)}</t></is></c>`);
  const widths = cols.map((c) => {
    const longest = Math.max(
      c.label.length,
      ...sh.rows.slice(0, 200).map((x) => String(x[c.key] ?? '').length),
    );
    return Math.min(48, Math.max(c.kind === 'text' ? 14 : 12, longest + (c.kind === 'money' ? 5 : 2)));
  });
  const last = colName(cols.length - 1);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headRow}" topLeftCell="A${headRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
${sh.rows.length ? `<autoFilter ref="A${headRow}:${last}${lastData}"/>` : ''}
<pageSetup orientation="${cols.length > 6 ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

export function toXlsx(doc: ExportDoc): Buffer {
  const used = new Set<string>();
  const names = doc.sheets.map((s) => sheetName(s.name, used));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join(
        '',
      )}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
    'docProps/core.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(doc.title)}</dc:title><dc:subject>${xml(doc.subtitle)}</dc:subject><dc:creator>${xml(doc.business)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${doc.generatedAt.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
      .map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join(
        '',
      )}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(STYLES),
  };
  doc.sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(doc, s))));
  return Buffer.from(zipSync(files, { level: 6, mtime: doc.generatedAt }));
}

// ------------------------------------------------------------------ PDF

const FONT_DIR = join(__dirname, '../../../assets/fonts');
let fonts: { body: Buffer; display: Buffer } | null = null;
const loadFonts = () =>
  (fonts ??= {
    body: readFileSync(join(FONT_DIR, 'IBMPlexSans-Variable-latin.woff2')),
    display: readFileSync(join(FONT_DIR, 'Manrope-Variable-latin.woff2')),
  });

const nf = new Intl.NumberFormat('id-ID');
const nf1 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf3 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 });
export function formatCell(v: Cell, kind: ColKind): string {
  if (v === null || v === undefined || v === '') return '–';
  if (typeof v === 'string') {
    if (kind === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      const [y, m, d] = v.split('-');
      return `${d}/${m}/${y}`;
    }
    return v;
  }
  if (kind === 'money') return `${v < 0 ? '−' : ''}Rp${nf.format(Math.abs(v))}`;
  if (kind === 'pct') return `${nf1.format(v)}%`;
  if (kind === 'num') return nf3.format(v);
  return nf.format(v);
}

const stamp = (doc: ExportDoc) =>
  new Intl.DateTimeFormat('id-ID', {
    timeZone: doc.timezone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(doc.generatedAt);

const INK = '#1F1C19';
const MUTED = '#6B6560';
const LINE = '#DDD6CC';
const HEAD = '#EDE8E1';
const RUST = '#943F2D';

export function toPdf(doc: ExportDoc): Promise<Buffer> {
  const f = loadFonts();
  const wide = doc.sheets.some((s) => s.columns.length > 6);
  const pdf = new PDFDocument({
    size: 'A4',
    layout: wide ? 'landscape' : 'portrait',
    margins: { top: 40, bottom: 48, left: 40, right: 40 },
    bufferPages: true,
    info: {
      Title: doc.title,
      Subject: doc.subtitle,
      Author: doc.business,
      Creator: 'TENANT OS',
      Producer: 'TENANT OS',
      CreationDate: doc.generatedAt,
    },
  });
  pdf.registerFont('body', f.body, 'Regular');
  pdf.registerFont('semi', f.body, 'SemiBold');
  pdf.registerFont('display', f.display, 'Bold');
  const chunks: Buffer[] = [];
  pdf.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const bottom = () => pdf.page.height - pdf.page.margins.bottom;

  // title block
  pdf
    .font('semi')
    .fontSize(9)
    .fillColor(RUST)
    .text(doc.business.toUpperCase(), left, 40, { characterSpacing: 0.6 });
  pdf.moveDown(0.2).font('display').fontSize(18).fillColor(INK).text(doc.title);
  pdf.moveDown(0.2).font('body').fontSize(9.5).fillColor(MUTED).text(doc.subtitle, { width });
  pdf.text(`Dibuat ${stamp(doc)} oleh ${doc.generatedBy}`, { width });
  pdf.moveDown(0.8);

  for (const [si, sh] of doc.sheets.entries()) {
    const weights = sh.columns.map((c) => c.width ?? (c.kind === 'text' ? 2 : 1));
    const total = weights.reduce((s, w) => s + w, 0);
    const colW = weights.map((w) => (w / total) * width);
    const pad = 5;
    const rowH = (cells: string[], font: string, size: number) => {
      pdf.font(font).fontSize(size);
      return Math.max(...cells.map((t, i) => pdf.heightOfString(t, { width: colW[i]! - pad * 2 }))) + 7;
    };
    const drawRow = (
      cells: string[],
      opts: { font: string; size: number; fill?: string; color?: string; rule?: boolean; topRule?: boolean },
    ) => {
      const h = rowH(cells, opts.font, opts.size);
      if (pdf.y + h > bottom()) {
        pdf.addPage();
        pdf.y = pdf.page.margins.top;
        if (!opts.fill) header();
      }
      const y = pdf.y;
      if (opts.fill) pdf.rect(left, y, width, h).fill(opts.fill);
      if (opts.topRule)
        pdf
          .moveTo(left, y)
          .lineTo(left + width, y)
          .lineWidth(0.8)
          .strokeColor(MUTED)
          .stroke();
      let x = left;
      cells.forEach((t, i) => {
        const c = sh.columns[i]!;
        pdf
          .font(opts.font)
          .fontSize(opts.size)
          .fillColor(opts.color ?? INK)
          .text(t, x + pad, y + 3.5, {
            width: colW[i]! - pad * 2,
            align: c.kind === 'text' || c.kind === 'date' ? 'left' : 'right',
          });
        x += colW[i]!;
      });
      if (opts.rule)
        pdf
          .moveTo(left, y + h)
          .lineTo(left + width, y + h)
          .lineWidth(0.4)
          .strokeColor(LINE)
          .stroke();
      pdf.y = y + h;
    };
    const header = () =>
      drawRow(
        sh.columns.map((c) => c.label),
        { font: 'semi', size: 8.5, fill: HEAD },
      );

    if (pdf.y + 60 > bottom()) pdf.addPage();
    if (doc.sheets.length > 1 || si > 0) {
      pdf.font('display').fontSize(12).fillColor(INK).text(sh.name, left, pdf.y, { width });
      pdf.moveDown(0.3);
    }
    header();
    if (!sh.rows.length)
      drawRow(
        sh.columns.map((_, i) => (i === 0 ? 'Tidak ada data untuk filter ini' : '')),
        { font: 'body', size: 8.5, color: MUTED, rule: true },
      );
    for (const r of sh.rows)
      drawRow(
        sh.columns.map((c) => formatCell(r[c.key] ?? null, c.kind)),
        { font: 'body', size: 8.5, rule: true },
      );
    if (sh.totals)
      drawRow(
        sh.columns.map((c) =>
          sh.totals![c.key] === undefined ? '' : formatCell(sh.totals![c.key] ?? null, c.kind),
        ),
        { font: 'semi', size: 8.5, topRule: true },
      );
    for (const n of sh.notes ?? []) {
      pdf.moveDown(0.4).font('body').fontSize(8).fillColor(MUTED).text(n, left, pdf.y, { width });
    }
    pdf.moveDown(1);
  }

  // page numbers
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    pdf.page.margins.bottom = 0; // writing inside the bottom margin must not open a new page
    const y = pdf.page.height - 30;
    pdf.font('body').fontSize(7.5).fillColor(MUTED);
    pdf.text(`${doc.business} · ${doc.title}`, left, y, { width: width / 2, lineBreak: false });
    pdf.text(`Halaman ${i + 1} dari ${range.count}`, left + width / 2, y, {
      width: width / 2,
      align: 'right',
      lineBreak: false,
    });
  }
  pdf.end();
  return done;
}
