import { formatQty, toMilli, unitChoices, type BaseUnit, type ItemUnitDef } from '@tenant-os/domain';
import { rp } from './sales';

export type { BaseUnit };
export { unitChoices };

export interface StockLocation {
  id: string;
  name: string;
  kind: 'outlet' | 'warehouse';
  outletId: string | null;
  status: string;
  accessible?: boolean;
}

export interface InventoryItem {
  id: string;
  name: string;
  sku: string;
  kind: 'ingredient' | 'packaging' | 'other';
  baseUnit: BaseUnit;
  standardCost: number;
  trackBatches: boolean;
  note: string | null;
  status: 'active' | 'archived';
  units: ItemUnitDef[];
  usedInRecipes?: number;
}

export interface StockRow {
  id: string;
  name: string;
  sku: string;
  kind: InventoryItem['kind'];
  unit: BaseUnit;
  trackBatches: boolean;
  qty: number;
  reserved: number;
  available: number;
  avgCost: number;
  costIsStandard: boolean;
  value: number;
  reorderPoint: number | null;
  parLevel: number | null;
  suggestion: number | null;
  dailyUsage: number;
  daysCover: number | null;
  nextExpiry: string | null;
  expiringQty: number;
  flags: { negative: boolean; low: boolean; expiring: boolean };
}

export interface StockOverview {
  location: { id: string; kind: string; outletId: string | null };
  items: StockRow[];
  totals: { value: number; items: number; low: number; negative: number; expiring: number };
}

export interface Movement {
  id: number;
  createdAt: string;
  location: { id: string; name: string };
  item: { id: string; name: string; unit: BaseUnit };
  kind: string;
  kindLabel: string;
  qty: number;
  unitCost: number;
  value: number;
  qtyAfter: number;
  negative: boolean;
  note: string | null;
  batches: { batchId: string; code: string; expiresOn: string | null; qty: number }[] | null;
  source: { type: string; id: string; label: string | null };
  createdBy: string | null;
}

export interface ItemStock {
  item: InventoryItem;
  balance: { qty: number; avgCost: number; costIsStandard: boolean };
  rule: { reorderPoint: number; parLevel: number } | null;
  batches: {
    id: string;
    code: string;
    expiresOn: string | null;
    qtyReceived: number;
    qtyRemaining: number;
    unitCost: number;
    receivedAt: string;
  }[];
  movements: Movement[];
  locations: { id: string; name: string; kind: string; qty: number }[];
}

export const KIND_LABEL: Record<InventoryItem['kind'], string> = {
  ingredient: 'Bahan baku',
  packaging: 'Kemasan',
  other: 'Lainnya',
};
export const UNIT_LABEL: Record<BaseUnit, string> = {
  g: 'gram (g)',
  ml: 'mililiter (ml)',
  pcs: 'buah (pcs)',
};
export const WASTE_REASON: Record<string, string> = {
  expired: 'Kedaluwarsa',
  damaged: 'Rusak',
  spilled: 'Tumpah',
  prep_error: 'Salah buat',
  other: 'Lainnya',
};
export const MOVE_KIND: Record<string, string> = {
  opening: 'Saldo awal',
  receipt: 'Penerimaan',
  sale: 'Penjualan',
  waste: 'Waste',
  transfer_out: 'Transfer keluar',
  transfer_in: 'Transfer masuk',
  count: 'Selisih opname',
  adjustment: 'Koreksi',
  purchase_return: 'Retur pembelian',
};

/** "850 g", "1,25 kg" from a base-unit quantity. */
export const q = (qty: number, unit: BaseUnit, scale = true) => formatQty(toMilli(qty), unit, scale);
/** Signed quantity for ledgers: "+1,2 kg", "−36 g". */
export const sq = (qty: number, unit: BaseUnit) =>
  qty > 0 ? `+${q(qty, unit)}` : qty < 0 ? `−${q(-qty, unit)}` : q(0, unit);

const FRAC = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
/** Cost per base unit: "Rp 250/g", "Rp 18,5/ml" (fractions of a rupiah are real at gram scale). */
export const perUnit = (cost: number, unit: BaseUnit) => `Rp ${FRAC.format(cost)}/${unit}`;
export const pct = (bp: number | null) => (bp === null ? '—' : `${FRAC.format(bp / 100)}%`);
export const money = rp;

/** Food cost thresholds used for colour + label (a coffee bar usually aims for 25–35%). */
export function foodCostTone(bp: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (bp === null) return 'neutral';
  if (bp <= 3500) return 'success';
  if (bp <= 4500) return 'warning';
  return 'danger';
}

/** Parses an Indonesian-typed decimal ("1,5" or "1.5"). */
export function parseQty(s: string): number | null {
  const t = s.trim().replace(/\s/g, '');
  if (!t) return null;
  const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

export const fmtDate = (s: string | null) =>
  s
    ? new Date(`${s.length === 10 ? `${s}T00:00:00` : s}`).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—';
export const fmtTime = (s: string) =>
  new Date(s).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Days until a YYYY-MM-DD date (negative = past). */
export function daysUntil(ymd: string): number {
  const d = new Date(`${ymd}T00:00:00`);
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - t.getTime()) / 86_400_000);
}

export interface CountSummary {
  id: string;
  number: number;
  status: 'open' | 'posted' | 'cancelled';
  location: { id: string; name: string };
  note: string | null;
  lines: number;
  counted: number;
  varianceValue: number | null;
  createdBy: string | null;
  createdAt: string;
  postedBy: string | null;
  postedAt: string | null;
}

export const COUNT_STATUS: Record<CountSummary['status'], [string, 'warning' | 'success' | 'neutral']> = {
  open: ['Sedang dihitung', 'warning'],
  posted: ['Diposting', 'success'],
  cancelled: ['Dibatalkan', 'neutral'],
};

/** "Gudang · Pusat" for a warehouse unless its name already says so; an outlet location carries the outlet name. */
export const locLabel = (l: { kind: string; name: string }) => (l.kind === 'warehouse' && !/^gudang/i.test(l.name) ? `Gudang · ${l.name}` : l.name);
