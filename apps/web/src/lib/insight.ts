import type { InsightDimension } from '@tenant-os/contracts';
import { ApiError } from './api';

// ---------------------------------------------------------------- API shapes (Phase 7 insight)
export interface Kpis {
  orders: number;
  itemsSold: number;
  gross: number;
  discounts: number;
  sales: number;
  refunds: number;
  refundOrders: number;
  netSales: number;
  service: number;
  tax: number;
  aov: number;
  refundRate: number | null;
  memberOrders: number;
  memberSales: number;
  members: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  orders: number;
  qty: number | null;
  gross: number;
  discounts: number;
  sales: number;
  refunds: number | null;
  netSales: number | null;
  cost: number | null;
  margin: number | null;
  share: number | null;
  costCoverage?: number | null;
}

export interface Breakdown {
  by: InsightDimension;
  rows: BreakdownRow[];
  totals: BreakdownRow;
  note: string | null;
}

export interface HourCell {
  weekday: number;
  hour: number;
  orders: number;
  sales: number;
}

export interface Highlight {
  kind: 'up' | 'down' | 'info' | 'warn';
  title: string;
  body: string;
  href?: string;
}

export interface Overview {
  period: { from: string; to: string; days: number };
  previous: { from: string; to: string };
  filtered: boolean;
  kpis: Kpis;
  previousKpis: Kpis;
  change: {
    netSales: number | null;
    orders: number | null;
    aov: number | null;
    itemsSold: number | null;
    refunds: number | null;
    gross: number | null;
  };
  finance: null | {
    grossProfit: number;
    operatingProfit: number;
    foodCostPct: number | null;
    grossMarginPct: number | null;
    previous: { grossProfit: number; operatingProfit: number; foodCostPct: number | null };
    change: { grossProfit: number | null; operatingProfit: number | null };
    companyLines: boolean;
    /** menus sold with no known cost: food cost and margin leave them out */
    costGap: { products: number; names: string[]; sales: number; share: number | null } | null;
  };
  stock: {
    saleCost: number;
    manualWaste: number;
    wasteValue: number;
    wastePct: number | null;
    avgInventory: number;
    turnover: number | null;
    daysOnHand: number | null;
  };
  reconciliation: null | {
    orders: number;
    journal: number;
    diff: number;
    matches: boolean;
    pending: number;
    failing: number;
  };
  series: {
    unit: 'day' | 'week';
    points: { date: string; orders: number; sales: number; refunds: number; netSales: number }[];
  };
  hours: HourCell[];
  top: BreakdownRow[];
  low: BreakdownRow[];
  notSold: { id: string; name: string }[];
  payments: BreakdownRow[];
  channels: BreakdownRow[];
  highlights: Highlight[];
  posting: { pending: number; failing: number };
}

export interface InsightOptions {
  today: string;
  timezone: string;
  outlets: { id: string; name: string }[];
  tiers: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  employees: { id: string; name: string }[];
  allOutlets: boolean;
}

export type MenuClass = 'star' | 'plowhorse' | 'puzzle' | 'dog';
export interface MenuItem {
  productId: string;
  name: string;
  sku: string | null;
  category: string | null;
  price: number | null;
  hasRecipe: boolean;
  qty: number;
  prevQty: number;
  qtyChange: number | null;
  orders: number;
  gross: number;
  discounts: number;
  sales: number;
  cost: number | null;
  costCoverage: number | null;
  margin: number | null;
  marginPct: number | null;
  unitMargin: number | null;
  share: number;
  class: MenuClass | null;
  classLabel: string | null;
  advice: string | null;
}
export interface MenuReport {
  period: { from: string; to: string };
  previous: { from: string; to: string };
  popularityThreshold: number;
  marginThreshold: number;
  items: MenuItem[];
  unsold: { productId: string; name: string; category: string | null; price: number }[];
  counts: Record<MenuClass | 'noCost', number>;
  totals: { qty: number; sales: number; cost: number | null; margin: number | null };
}

export interface HoursReport {
  cells: HourCell[];
  byHour: BreakdownRow[];
  byWeekday: BreakdownRow[];
}

export interface OutletRow {
  outletId: string;
  name: string;
  kpis: Kpis;
  change: { netSales: number | null; orders: number | null; aov: number | null };
  grossProfit: number | null;
  foodCostPct: number | null;
  peakHour: number | null;
  rating: number | null;
  ratingCount: number;
  share: number | null;
}
export interface OutletsReport {
  period: { from: string; to: string };
  previous: { from: string; to: string };
  rows: OutletRow[];
  total: number;
}

export interface PromoRow {
  key: string;
  source: 'promotion' | 'reward';
  name: string;
  kind: string;
  vouchers: number;
  orders: number;
  discount: number;
  gross: number;
  sales: number;
  aov: number;
  discountRate: number | null;
}
export interface PromoGroup {
  orders: number;
  gross: number;
  discounts: number;
  sales: number;
  aov: number;
  grossAov: number;
}
export interface PromotionsReport {
  period: { from: string; to: string };
  rows: PromoRow[];
  withPromo: PromoGroup;
  without: PromoGroup;
  promoShare: number | null;
  totalDiscount: number;
}

export interface CustomersReport {
  period: { from: string; to: string };
  previous: { from: string; to: string };
  active: number;
  newMembers: number;
  returning: number;
  retention: { previousActive: number; kept: number; rate: number | null };
  repeatRate: number | null;
  memberOrders: number;
  memberSales: number;
  memberShare: number | null;
  memberAov: number;
  guestOrders: number;
  guestAov: number;
  frequency: { label: string; members: number }[];
  top: {
    customerId: string;
    name: string;
    phone: string | null;
    tier: string | null;
    orders: number;
    sales: number;
  }[];
}

export interface ForecastReport {
  today: string;
  historyFrom: string;
  history: { date: string; sales: number; orders: number }[];
  todaySoFar: { sales: number; orders: number };
  days: { date: string; weekday: number; value: number; low: number; high: number; orders: number }[];
  totals: { sales: number; orders: number };
  method: {
    weeks: number;
    trend: number;
    trendRaw: number | null;
    backtestError: number | null;
    historyDays: number;
    enough: boolean;
  };
  assumptions: string[];
}

// ---------------------------------------------------------------- filters
export interface InsightFilter {
  from: string;
  to: string;
  outletId?: string;
  channel?: string;
  type?: string;
  employeeId?: string;
  method?: string;
  segment?: string;
  categoryId?: string;
}

export const filterQuery = (f: object) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(f as Record<string, unknown>))
    if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  return s.toString();
};

export const DIMENSIONS: [InsightDimension, string][] = [
  ['day', 'Hari'],
  ['week', 'Minggu'],
  ['month', 'Bulan'],
  ['product', 'Menu'],
  ['category', 'Kategori'],
  ['outlet', 'Outlet'],
  ['employee', 'Kasir'],
  ['payment', 'Metode bayar'],
  ['channel', 'Kanal'],
  ['type', 'Jenis pesanan'],
  ['segment', 'Pelanggan'],
  ['hour', 'Jam'],
  ['weekday', 'Hari dalam minggu'],
];

export const CHANNELS: [string, string][] = [
  ['pos', 'Kasir'],
  ['self_order', 'QR self-order'],
];
export const ORDER_TYPES: [string, string][] = [
  ['dine_in', 'Makan di tempat'],
  ['takeaway', 'Bawa pulang'],
];
export const METHODS: [string, string][] = [
  ['cash', 'Tunai'],
  ['qris', 'QRIS'],
  ['card', 'Kartu'],
  ['ewallet', 'E-wallet'],
  ['va', 'Virtual account'],
];
export const WEEKDAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
export const WEEKDAYS_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export const MENU_CLASS: Record<MenuClass, { label: string; short: string }> = {
  star: { label: 'Andalan', short: 'Laku & untung' },
  plowhorse: { label: 'Laris, margin tipis', short: 'Laku, untung kecil' },
  puzzle: { label: 'Untung, kurang laku', short: 'Untung besar, jarang dibeli' },
  dog: { label: 'Perlu ditinjau', short: 'Jarang dibeli, untung kecil' },
};

// ---------------------------------------------------------------- formatting
/** "+12,5%" / "−3%" / null when there is nothing to compare with */
export function pctText(v: number | null | undefined, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const s = Math.abs(v).toLocaleString('id-ID', { maximumFractionDigits: digits });
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${s}%`;
}
export const pctPlain = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? '—'
    : `${v.toLocaleString('id-ID', { maximumFractionDigits: digits })}%`;
export const num = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : v.toLocaleString('id-ID');
export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}.00`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export const dayShort = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

/** How a breakdown row is named on screen: dates and hours read as words, the rest as the server labels them. */
export function rowLabel(by: InsightDimension, r: { key: string; label: string }) {
  if (by === 'day') return dayShort(r.key);
  if (by === 'week') return `Mg ${dayShort(r.key)}`;
  if (by === 'month') return `${MONTHS[Number(r.key.slice(5, 7)) - 1]} ${r.key.slice(0, 4)}`;
  if (by === 'hour') return hourLabel(Number(r.key));
  if (by === 'weekday') return WEEKDAYS[Number(r.key)] ?? r.label;
  return r.label;
}

// ---------------------------------------------------------------- export downloads
export type ExportFormat = 'csv' | 'xlsx' | 'pdf';
export const EXPORT_FORMATS: [ExportFormat, string, string][] = [
  ['xlsx', 'Excel', '.xlsx, dengan format angka'],
  ['csv', 'CSV', 'untuk diolah di aplikasi lain'],
  ['pdf', 'PDF', 'siap cetak, dengan keterangan filter'],
];

/** Downloads a report file from the API with the same session, using the server's file name. */
export async function downloadExport(params: Record<string, string | number | undefined>) {
  const res = await fetch(`/api/v1/insight/export?${filterQuery(params)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Ekspor gagal', e.details);
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const name =
    /filename\*=UTF-8''([^;]+)/.exec(cd)?.[1] ??
    /filename="([^"]+)"/.exec(cd)?.[1] ??
    `laporan.${params.format}`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = decodeURIComponent(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return a.download;
}
