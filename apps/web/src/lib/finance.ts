import { addDays, localDate } from '@tenant-os/domain';
import { rp } from './sales';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

// ---------------------------------------------------------------- purchasing
export interface Supplier {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTermsDays: number;
  taxId: string | null;
  bankAccount: string | null;
  note: string | null;
  status: 'active' | 'archived';
  openBalance?: number;
  overdue?: number;
  openBills?: number;
  spend90d?: number;
  lastDeliveryAt?: string | null;
  items?: number;
}

export type SupplierDetail = Omit<Supplier, 'items'> & { items: SupplierItemRow[] };

export interface SupplierItemRow {
  itemId: string;
  name: string;
  baseUnit: string;
  supplierSku: string | null;
  unitName: string;
  unitFactor: number;
  lastPrice: number | null;
  lastPriceAt: string | null;
  history: { at: string; unitName: string; unitPrice: number; perBase: number }[];
}

export type PoStatus = 'draft' | 'submitted' | 'approved' | 'partially_received' | 'received' | 'closed' | 'cancelled';
export const PO_STATUS: Record<PoStatus, [string, Tone]> = {
  draft: ['Draf', 'neutral'],
  submitted: ['Menunggu persetujuan', 'warning'],
  approved: ['Disetujui, menunggu barang', 'info'],
  partially_received: ['Diterima sebagian', 'warning'],
  received: ['Diterima lengkap', 'success'],
  closed: ['Ditutup', 'neutral'],
  cancelled: ['Dibatalkan', 'neutral'],
};

export interface PoSummary {
  id: string;
  number: string;
  status: PoStatus;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  expectedOn: string | null;
  total: number;
  lines: number;
  progress: number;
  createdAt: string;
}

export interface PoDetail {
  id: string;
  number: string;
  status: PoStatus;
  supplier: Supplier;
  location: { id: string; name: string; kind: string };
  expectedOn: string | null;
  note: string | null;
  total: number;
  lines: {
    id: string;
    itemId: string;
    name: string;
    baseUnit: string;
    unitName: string;
    unitFactor: number;
    qty: number;
    unitPrice: number;
    value: number;
    received: number;
    remaining: number;
  }[];
  receipts: {
    id: string;
    createdAt: string;
    createdBy: string | null;
    reference: string | null;
    payment: Payment;
    total: number;
    lines: number;
    bill: { id: string; number: string; status: BillStatus; dueOn: string } | null;
  }[];
  history: { at: string; by: string | null; label: string }[];
  can: { edit: boolean; submit: boolean; approve: boolean; receive: boolean; close: boolean; cancel: boolean };
}

export type Payment = 'cash' | 'bank' | 'payable';
export const PAYMENT_LABEL: Record<Payment, string> = { cash: 'Tunai (kas)', bank: 'Transfer bank', payable: 'Tempo (hutang)' };

export type BillStatus = 'open' | 'partially_paid' | 'paid' | 'void';
export const BILL_STATUS: Record<BillStatus, [string, Tone]> = {
  open: ['Belum dibayar', 'warning'],
  partially_paid: ['Dibayar sebagian', 'info'],
  paid: ['Lunas', 'success'],
  void: ['Dibatalkan', 'neutral'],
};

export interface Bill {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  sourceType: 'receipt' | 'expense';
  sourceId: string;
  reference: string | null;
  issuedOn: string;
  dueOn: string;
  total: number;
  paid: number;
  credited: number;
  open: number;
  status: BillStatus;
  overdue: boolean;
  daysLate: number;
  createdAt: string;
}

export interface BillDetail extends Bill {
  note: string | null;
  source: { type: string; id: string; label: string; poId?: string } | null;
  payments: {
    id: string;
    number: string;
    paidOn: string;
    amount: number;
    account: { id: string; name: string; code: string } | null;
    reference: string | null;
    note: string | null;
    journal: { id: string; number: number } | null;
  }[];
  returns: { id: string; number: string; total: number; reason: string; createdAt: string }[];
}

export interface Aging {
  today: string;
  total: number;
  buckets: Record<AgingBucket, number>;
  suppliers: { supplierId: string; name: string; total: number; buckets: Record<AgingBucket, number>; bills: number; nextDue: string | null }[];
}
export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const AGING: [AgingBucket, string][] = [
  ['current', 'Belum jatuh tempo'],
  ['d1_30', 'Telat 1–30 hari'],
  ['d31_60', '31–60 hari'],
  ['d61_90', '61–90 hari'],
  ['d90_plus', '> 90 hari'],
];

export interface PurchaseReturnRow {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  settlement: 'credit' | 'cash' | 'bank';
  bill: { id: string; number: string } | null;
  total: number;
  stockValue: number;
  reason: string;
  note: string | null;
  createdAt: string;
  lines: { itemId: string; name: string; unitName: string; unitQty: number; unitPrice: number; value: number }[];
}
export const SETTLEMENT_LABEL = { credit: 'Potong tagihan', cash: 'Uang kembali (kas)', bank: 'Uang kembali (bank)' } as const;

export interface PriceChange {
  itemId: string;
  name: string;
  unit: string;
  previous: number;
  current: number;
  pct: number;
}

// ---------------------------------------------------------------- finance
export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'cogs' | 'expense' | 'other_income' | 'other_expense';
export const ACCOUNT_TYPE: Record<AccountType, string> = {
  asset: 'Aset',
  liability: 'Kewajiban',
  equity: 'Ekuitas',
  revenue: 'Pendapatan',
  cogs: 'HPP',
  expense: 'Beban',
  other_income: 'Pendapatan lain',
  other_expense: 'Beban lain',
};

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  systemKey: string | null;
  isCash: boolean;
  description: string | null;
  status: 'active' | 'archived';
  autoOnly: boolean;
  balance?: number;
  lines?: number;
}

export interface CashAccount {
  id: string;
  code: string;
  name: string;
  systemKey: string | null;
  balance?: number;
}

export interface Posting {
  pending: number;
  failing: number;
  lastError: string | null;
}

export interface PnlSection {
  key: 'revenue' | 'cogs' | 'expense' | 'other';
  label: string;
  accounts: { id: string; code: string; name: string; systemKey: string | null; amount: number; prev: number }[];
  total: number;
  prev: number;
}
export interface Pnl {
  period: { from: string; to: string; outletId: string | null };
  previous: { from: string; to: string };
  sections: PnlSection[];
  gross: { label: string; amount: number; prev: number };
  operating: { label: string; amount: number; prev: number };
  net: { label: string; amount: number; prev: number };
  salesNet: number;
  foodCostPct: number | null;
  series: { date: string; revenue: number; cogs: number; expense: number; net: number }[];
  posting: Posting;
}

export interface BalanceSheet {
  asOf: string;
  assets: { items: BsRow[]; total: number };
  liabilities: { items: BsRow[]; total: number };
  equity: { items: BsRow[]; earnings: number; total: number };
  balanced: boolean;
  checks: { key: string; label: string; journal: number; source: number; ok: boolean }[];
  posting: Posting;
}
export interface BsRow {
  id: string;
  code: string;
  name: string;
  systemKey: string | null;
  isCash?: boolean;
  amount: number;
}

export interface CashFlow {
  period: { from: string; to: string };
  opening: number;
  lines: { key: string; label: string; group: 'operating' | 'investing' | 'financing'; inflow: number; outflow: number; net: number; count: number }[];
  operating: number;
  investing: number;
  financing: number;
  net: number;
  closing: number;
  reconciles: boolean;
  accounts: { id: string; code: string; name: string; opening: number; inflow: number; outflow: number; closing: number }[];
  daily: { date: string; net: number }[];
  posting: Posting;
}

export interface JournalRow {
  id: string;
  number: number;
  date: string;
  originalDate: string | null;
  description: string;
  sourceType: string;
  sourceLabel: string;
  amount: number;
  reversed: boolean;
  isReversal: boolean;
  lines: { account: { code: string; name: string }; debit: number; credit: number }[];
}

export interface JournalDetail {
  id: string;
  number: number;
  date: string;
  originalDate: string | null;
  description: string;
  sourceType: string;
  sourceLabel: string;
  source: { kind: string; id: string; label: string } | null;
  createdBy: string | null;
  createdAt: string;
  reversedBy: { id: string; number: number; date: string } | null;
  reversalOf: { id: string; number: number } | null;
  canReverse: boolean;
  lines: { account: { id: string; code: string; name: string }; outlet: { id: string; name: string } | null; debit: number; credit: number; memo: string | null }[];
}

export interface Ledger {
  account: { id: string; code: string; name: string; type: AccountType; isCash: boolean; systemKey: string | null };
  period: { from: string; to: string };
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  lines: { journalId: string; number: number; date: string; description: string; sourceLabel: string; memo: string | null; outlet: string | null; debit: number; credit: number; balance: number }[];
  truncated: boolean;
}

export interface ExpenseRow {
  id: string;
  number: string;
  spentOn: string;
  amount: number;
  description: string;
  reference: string | null;
  account: { id: string; code: string; name: string } | null;
  outlet: { id: string; name: string } | null;
  payment: Payment;
  payAccount: { id: string; code: string; name: string } | null;
  supplier: { id: string; name: string } | null;
  bill: { id: string; number: string; status: BillStatus } | null;
  journal: { id: string; number: number };
  voided: { at: string; reason: string | null; journal: { id: string; number: number } | null } | null;
  createdAt: string;
}

export const SOURCE_FILTERS: [string, string][] = [
  ['', 'Semua sumber'],
  ['order', 'Penjualan'],
  ['refund', 'Refund'],
  ['stock', 'Stok & HPP'],
  ['waste', 'Waste pesanan'],
  ['supplier_payment', 'Bayar pemasok'],
  ['expense', 'Biaya'],
  ['cash_transfer', 'Pindah kas/bank'],
  ['manual', 'Jurnal manual'],
  ['reversal', 'Pembalik'],
];

// ---------------------------------------------------------------- helpers
export const today = () => localDate(new Date(), 'Asia/Jakarta');
export const jno = (n: number) => `JU-${String(n).padStart(4, '0')}`;

export type Preset = 'today' | 'week' | 'month' | 'last_month' | 'year';
export const PRESETS: [Preset, string][] = [
  ['today', 'Hari ini'],
  ['week', '7 hari'],
  ['month', 'Bulan ini'],
  ['last_month', 'Bulan lalu'],
  ['year', 'Tahun ini'],
];
export function presetRange(p: Preset): { from: string; to: string } {
  const t = today();
  const first = `${t.slice(0, 8)}01`;
  switch (p) {
    case 'today':
      return { from: t, to: t };
    case 'week':
      return { from: addDays(t, -6), to: t };
    case 'month':
      return { from: first, to: t };
    case 'last_month': {
      const end = addDays(first, -1);
      return { from: `${end.slice(0, 8)}01`, to: end };
    }
    case 'year':
      return { from: `${t.slice(0, 4)}-01-01`, to: t };
  }
}

/** Money for statements: negatives in parentheses, the way accountants print them. */
export const acct = (n: number) => (n < 0 ? `(${rp(-n)})` : rp(n));
export const delta = (cur: number, prev: number) => {
  if (!prev) return null;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
};
export const periodLabel = (from: string, to: string) => {
  const f = (s: string, y = true) =>
    new Date(`${s}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', ...(y ? { year: 'numeric' } : {}) });
  return from === to ? f(from) : `${f(from, from.slice(0, 4) !== to.slice(0, 4))} – ${f(to)}`;
};
export const digits = (s: string) => Number(s.replace(/\D/g, '')) || 0;
export const moneyInput = (s: string) => (s ? Number(s.replace(/\D/g, '')).toLocaleString('id-ID') : '');
export { addDays };
