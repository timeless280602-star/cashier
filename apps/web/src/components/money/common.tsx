'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import type { Account, CashAccount, Posting, Supplier } from '@/lib/finance';
import type { StockLocation } from '@/lib/stock';
import { locLabel } from '@/lib/stock';
import { Select } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export const useSuppliers = (enabled = true) =>
  useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<Supplier[]>('/purchasing/suppliers'), enabled });

export const useCashAccounts = (enabled = true) =>
  useQuery({ queryKey: ['cash-accounts'], queryFn: () => api.get<CashAccount[]>('/finance/cash-accounts'), enabled });

export const useStockLocations = (enabled = true) =>
  useQuery({ queryKey: ['stock-locations'], queryFn: () => api.get<StockLocation[]>('/inventory/locations'), enabled });

export const useAccounts = (enabled = true) =>
  useQuery({ queryKey: ['accounts'], queryFn: () => api.get<Account[]>('/finance/accounts'), enabled });

/** Everything that shows money or purchases, refreshed after a change. */
export function useMoneyRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['purchase-orders', 'purchase-order', 'bills', 'bill', 'aging', 'suppliers', 'supplier', 'returns', 'pnl', 'balance-sheet', 'cash-flow', 'journals', 'journal', 'accounts', 'ledger', 'expenses', 'cash-accounts', 'finance-settings', 'trial-balance', 'stock', 'movements', 'receipts', 'item-stock'])
      qc.invalidateQueries({ queryKey: [k] });
  };
}

export function errorText(e: unknown) {
  if (e instanceof ApiError && e.details?.fields) return Object.values(e.details.fields)[0] ?? e.message;
  return e instanceof Error ? e.message : 'Terjadi kesalahan';
}

export function SupplierSelect({ id, value, onChange, suppliers, allowNone, label = 'Pemasok' }: { id: string; value: string; onChange: (v: string) => void; suppliers: Supplier[]; allowNone?: string; label?: string }) {
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{allowNone ?? 'Pilih pemasok…'}</option>
      {suppliers
        .filter((s) => s.status === 'active' || s.id === value)
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.paymentTermsDays ? ` · tempo ${s.paymentTermsDays} hari` : ''}
          </option>
        ))}
    </Select>
  );
}

export function LocationSelect({ id, value, onChange, locations, label = 'Lokasi terima' }: { id: string; value: string; onChange: (v: string) => void; locations: StockLocation[]; label?: string }) {
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {locations.map((l) => (
        <option key={l.id} value={l.id}>
          {locLabel(l)}
        </option>
      ))}
    </Select>
  );
}

export function CashAccountSelect({ id, value, onChange, accounts, label = 'Dari akun' }: { id: string; value: string; onChange: (v: string) => void; accounts: CashAccount[]; label?: string }) {
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} · {a.name}
        </option>
      ))}
    </Select>
  );
}

/** Whether every sale, stock movement and refund has reached the journal yet. */
export function PostingStatus({ posting, fetching }: { posting?: Posting; fetching?: boolean }) {
  if (!posting) return null;
  const failing = posting.failing > 0;
  const pending = posting.pending > 0;
  return (
    <p
      className={cn('inline-flex items-center gap-1.5 text-xs font-semibold', failing ? 'text-danger-text' : pending ? 'text-warning-text' : 'text-success-text')}
      title={posting.lastError ?? undefined}
      role={failing ? 'alert' : undefined}
    >
      {fetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : failing || pending ? <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}
      {failing
        ? `${posting.failing} transaksi gagal dijurnal, dicoba lagi otomatis`
        : pending
          ? `${posting.pending} transaksi sedang dijurnal`
          : 'Semua transaksi sudah dijurnal'}
    </p>
  );
}

/** Thin horizontal progress used for PO delivery and bill payment. */
export function Progress({ value, tone = 'copper', label }: { value: number; tone?: 'copper' | 'success' | 'warning'; label: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div
        className={cn('h-full rounded-full', tone === 'success' ? 'bg-success' : tone === 'warning' ? 'bg-warning' : 'bg-copper')}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}
