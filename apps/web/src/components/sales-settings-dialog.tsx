'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { priceOrder } from '@tenant-os/domain';
import { api } from '@/lib/api';
import { useFormErrors } from '@/lib/hooks';
import { ORDER_TYPE_LABEL, rp, type OutletSettings } from "@/lib/sales";
import type { OrderType } from "@tenant-os/domain";
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { TableSkeleton } from '@/components/ui/misc';

type Form = {
  taxEnabled: boolean; taxName: string; taxRate: string; taxIncludesService: boolean;
  serviceEnabled: boolean; serviceRate: string; serviceOrderTypes: OrderType[];
  kitchenTrigger: 'on_paid' | 'on_create'; stockTrigger: 'on_paid' | 'on_prepare'; receiptHeader: string; receiptFooter: string;
  selfOrderEnabled: boolean; selfOrderExpiryMin: string; selfOrderTakeaway: boolean;
  offlineCashEnabled: boolean; offlineMaxHours: string;
};
const toBp = (s: string) => Math.round(parseFloat(s.replace(',', '.') || '0') * 100);
const fromBp = (bp: number) => String(bp / 100).replace('.', ',');

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** Per-outlet tax, service charge, kitchen and stock triggers, and receipt text. */
export function SalesSettingsDialog({ outlet, onClose }: { outlet: { id: string; name: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const q = useQuery({ queryKey: ['sales-settings', outlet.id], queryFn: () => api.get<OutletSettings>(`/outlets/${outlet.id}/sales-settings`) });
  const [f, setF] = useState<Form | null>(null);
  useEffect(() => {
    const s = q.data;
    if (s && !f)
      setF({
        taxEnabled: s.taxEnabled, taxName: s.taxName, taxRate: fromBp(s.taxRateBp), taxIncludesService: s.taxIncludesService,
        serviceEnabled: s.serviceEnabled, serviceRate: fromBp(s.serviceRateBp), serviceOrderTypes: s.serviceOrderTypes,
        kitchenTrigger: s.kitchenTrigger, stockTrigger: s.stockTrigger ?? 'on_paid', receiptHeader: s.receiptHeader ?? '', receiptFooter: s.receiptFooter ?? '',
        selfOrderEnabled: s.selfOrderEnabled, selfOrderExpiryMin: String(s.selfOrderExpiryMin), selfOrderTakeaway: s.selfOrderTakeaway,
        offlineCashEnabled: s.offlineCashEnabled ?? true, offlineMaxHours: String(s.offlineMaxHours ?? 72),
      });
  }, [q.data, f]);

  const body = f && {
    taxEnabled: f.taxEnabled, taxName: f.taxName.trim(), taxRateBp: toBp(f.taxRate), taxIncludesService: f.taxIncludesService,
    serviceEnabled: f.serviceEnabled, serviceRateBp: toBp(f.serviceRate), serviceOrderTypes: f.serviceOrderTypes,
    kitchenTrigger: f.kitchenTrigger, stockTrigger: f.stockTrigger, receiptHeader: f.receiptHeader.trim() || null, receiptFooter: f.receiptFooter.trim() || null,
    selfOrderEnabled: f.selfOrderEnabled, selfOrderExpiryMin: parseInt(f.selfOrderExpiryMin || '0', 10), selfOrderTakeaway: f.selfOrderTakeaway,
    offlineCashEnabled: f.offlineCashEnabled, offlineMaxHours: parseInt(f.offlineMaxHours || '0', 10),
  };
  const save = useMutation({
    mutationFn: () => api.put(`/outlets/${outlet.id}/sales-settings`, body),
    onSuccess: () => {
      toast.success('Pengaturan penjualan disimpan');
      qc.invalidateQueries({ queryKey: ['sales-settings', outlet.id] });
      onClose();
    },
    onError: errs.handle,
  });

  // Live example with the same pricing engine the POS and API use.
  let example: { service: number; tax: number; total: number } | null = null;
  if (body && body.taxRateBp >= 0 && body.taxRateBp <= 10000 && body.serviceRateBp >= 0 && body.serviceRateBp <= 10000) {
    try {
      example = priceOrder({ type: 'dine_in', lines: [{ unitPrice: 100_000, qty: 1 }] }, body);
    } catch { example = null; }
  }
  const upd = (p: Partial<Form>) => f && setF({ ...f, ...p });

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Pajak, service & self-order · ${outlet.name}`}
      description="Berlaku untuk pesanan baru. Pesanan lama tetap memakai tarif saat dibuat."
      footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" disabled={!f} loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}
    >
      {!f ? (
        <TableSkeleton rows={4} cols={2} />
      ) : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <fieldset className="space-y-3">
            <Check checked={f.taxEnabled} onChange={(v) => upd({ taxEnabled: v })}>Kenakan pajak</Check>
            {f.taxEnabled && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Nama pajak" htmlFor="ss-tn" error={errs.fields.taxName}><Input id="ss-tn" value={f.taxName} onChange={(e) => upd({ taxName: e.target.value })} /></Field>
                <Field label="Tarif (%)" htmlFor="ss-tr" error={errs.fields.taxRateBp}><Input id="ss-tr" inputMode="decimal" value={f.taxRate} onChange={(e) => upd({ taxRate: e.target.value.replace(/[^\d,.]/g, '') })} /></Field>
                <div className="col-span-2">
                  <Check checked={f.taxIncludesService} onChange={(v) => upd({ taxIncludesService: v })}>Pajak dihitung dari subtotal + service</Check>
                </div>
              </div>
            )}
          </fieldset>
          <fieldset className="space-y-3 border-t border-border pt-4">
            <Check checked={f.serviceEnabled} onChange={(v) => upd({ serviceEnabled: v })}>Kenakan service charge</Check>
            {f.serviceEnabled && (
              <>
                <Field label="Tarif service (%)" htmlFor="ss-sr" error={errs.fields.serviceRateBp}>
                  <Input id="ss-sr" className="max-w-[140px]" inputMode="decimal" value={f.serviceRate} onChange={(e) => upd({ serviceRate: e.target.value.replace(/[^\d,.]/g, '') })} />
                </Field>
                <div className="flex flex-wrap gap-4">
                  {(Object.keys(ORDER_TYPE_LABEL) as (keyof typeof ORDER_TYPE_LABEL)[]).map((t) => (
                    <Check key={t} checked={f.serviceOrderTypes.includes(t)} onChange={(v) => upd({ serviceOrderTypes: v ? [...f.serviceOrderTypes, t] : f.serviceOrderTypes.filter((x) => x !== t) })}>
                      {ORDER_TYPE_LABEL[t]}
                    </Check>
                  ))}
                </div>
              </>
            )}
          </fieldset>
          {example && (
            <div className="rounded-md border border-border bg-surface-2 p-3 text-sm tabular-nums">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Contoh dine-in Rp100.000</p>
              <p>Service {rp(example.service)} · {f.taxName || 'Pajak'} {rp(example.tax)} · <b>Total {rp(example.total)}</b></p>
            </div>
          )}
          <fieldset className="space-y-3 border-t border-border pt-4">
            <Field label="Kirim ke dapur" htmlFor="ss-kt" hint="Untuk pesanan self-order yang dibayar di kasir, 'setelah lunas' mencegah dapur membuat pesanan yang belum dibayar.">
              <Select id="ss-kt" value={f.kitchenTrigger} onChange={(e) => upd({ kitchenTrigger: e.target.value as Form['kitchenTrigger'] })}>
                <option value="on_paid">Setelah lunas</option>
                <option value="on_create">Saat pesanan dibuat</option>
              </Select>
            </Field>
            <Field label="Stok bahan berkurang" htmlFor="ss-st" hint={f.stockTrigger === 'on_prepare' ? 'Bahan keluar saat dapur menandai item mulai dibuat atau selesai. Cocok bila outlet memakai layar dapur (KDS).' : 'Bahan keluar saat pesanan lunas. Cocok untuk outlet tanpa layar dapur.'}>
              <Select id="ss-st" value={f.stockTrigger} onChange={(e) => upd({ stockTrigger: e.target.value as Form['stockTrigger'] })}>
                <option value="on_paid">Saat pesanan lunas</option>
                <option value="on_prepare">Saat mulai dibuat di dapur</option>
              </Select>
            </Field>
          </fieldset>
          <fieldset className="space-y-3 border-t border-border pt-4">
            <Check checked={f.selfOrderEnabled} onChange={(v) => upd({ selfOrderEnabled: v })}>
              Self-order lewat QR <span className="text-muted">(tamu pesan dari HP, bayar di kasir)</span>
            </Check>
            {f.selfOrderEnabled && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Batas bayar (menit)"
                  htmlFor="ss-se"
                  error={errs.fields.selfOrderExpiryMin}
                  hint={f.kitchenTrigger === 'on_paid' ? 'Pesanan QR yang belum dibayar batal otomatis setelah ini (5–240).' : 'Tidak dipakai: pesanan langsung ke dapur, dibayar belakangan.'}
                >
                  <Input id="ss-se" className="max-w-[120px]" inputMode="numeric" value={f.selfOrderExpiryMin} disabled={f.kitchenTrigger !== 'on_paid'} onChange={(e) => upd({ selfOrderExpiryMin: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
                </Field>
                <div className="pt-6">
                  <Check checked={f.selfOrderTakeaway} onChange={(v) => upd({ selfOrderTakeaway: v })}>QR konter juga menerima bawa pulang</Check>
                </div>
              </div>
            )}
          </fieldset>
          <fieldset className="space-y-3 border-t border-border pt-4">
            <Check checked={f.offlineCashEnabled} onChange={(v) => upd({ offlineCashEnabled: v })}>
              Kasir tetap menerima tunai saat offline <span className="text-muted">(disimpan di perangkat, dikirim otomatis saat online)</span>
            </Check>
            {f.offlineCashEnabled && (
              <Field
                label="Tandai bila tersinkron lebih dari (jam)"
                htmlFor="ss-oh"
                error={errs.fields.offlineMaxHours}
                hint="Transaksi offline yang baru masuk server setelah ini diberi tanda untuk ditinjau manager (1–720)."
              >
                <Input id="ss-oh" className="max-w-[120px]" inputMode="numeric" value={f.offlineMaxHours} onChange={(e) => upd({ offlineMaxHours: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
              </Field>
            )}
          </fieldset>
          <fieldset className="space-y-3 border-t border-border pt-4">
            <Field label="Teks atas struk" htmlFor="ss-rh" error={errs.fields.receiptHeader}><Input id="ss-rh" maxLength={200} value={f.receiptHeader} onChange={(e) => upd({ receiptHeader: e.target.value })} placeholder="Contoh: NPWPD 12.345.678" /></Field>
            <Field label="Teks bawah struk" htmlFor="ss-rf" error={errs.fields.receiptFooter}><Input id="ss-rf" maxLength={200} value={f.receiptFooter} onChange={(e) => upd({ receiptFooter: e.target.value })} placeholder="Contoh: Terima kasih, sampai jumpa lagi" /></Field>
          </fieldset>
          <button type="submit" className="hidden" />
        </form>
      )}
    </Dialog>
  );
}
