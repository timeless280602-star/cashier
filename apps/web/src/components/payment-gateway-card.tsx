'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useFormErrors } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, ErrorState, Skeleton } from '@/components/ui/misc';

type Provider = 'midtrans' | 'xendit' | 'mock';
interface Gateway {
  configured: boolean;
  mockAllowed: boolean;
  id?: string;
  provider?: Provider;
  environment?: 'sandbox' | 'production';
  methods?: string[];
  enabled?: boolean;
  active?: boolean;
  credentialsHint?: string;
  webhookUrl?: string;
}

const PROVIDER_LABEL: Record<Provider, string> = { midtrans: 'Midtrans', xendit: 'Xendit', mock: 'Mode uji (simulasi)' };
const WEBHOOK_HELP: Record<Provider, string> = {
  midtrans: 'Tempel di Midtrans Dashboard → Settings → Payment → Notification URL.',
  xendit: 'Tempel di Xendit Dashboard → Settings → Callbacks → QR code paid. Salin juga Verification token dari halaman yang sama ke kolom di atas.',
  mock: 'Hanya untuk pengujian. Server produksi menolak mode ini.',
};

/** Each business picks its own gateway; secrets are write-only and stored encrypted. */
export function PaymentGatewayCard() {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const g = useQuery({ queryKey: ['payment-gateway'], queryFn: () => api.get<Gateway>('/payment-gateway') });
  const [f, setF] = useState({ provider: 'midtrans' as Provider, environment: 'sandbox' as 'sandbox' | 'production', enabled: true, serverKey: '', secretKey: '', callbackToken: '', secret: '' });
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const d = g.data;
    if (d?.configured) setF((x) => ({ ...x, provider: d.provider!, environment: d.environment!, enabled: d.enabled!, serverKey: '', secretKey: '', callbackToken: '', secret: '' }));
  }, [g.data]);

  const sameProvider = g.data?.configured && g.data.provider === f.provider;
  const creds =
    f.provider === 'midtrans' ? (f.serverKey ? { serverKey: f.serverKey } : undefined)
    : f.provider === 'xendit' ? (f.secretKey || f.callbackToken ? { secretKey: f.secretKey, callbackToken: f.callbackToken } : undefined)
    : f.secret ? { secret: f.secret } : undefined;
  const save = useMutation({
    mutationFn: () => api.put<Gateway>('/payment-gateway', { provider: f.provider, environment: f.provider === 'mock' ? 'sandbox' : f.environment, enabled: f.enabled, ...(creds ? { credentials: creds } : {}) }),
    onSuccess: (d) => { toast.success('Payment gateway disimpan'); qc.setQueryData(['payment-gateway'], d); },
    onError: errs.handle,
  });
  const remove = useMutation({
    mutationFn: () => api.del<Gateway>('/payment-gateway'),
    onSuccess: (d) => { toast.success('Payment gateway dihapus. POS kembali hanya tunai.'); qc.setQueryData(['payment-gateway'], d); setConfirm(false); },
    onError: (e) => toast.error(e.message),
  });
  const keep = sameProvider ? `Tersimpan (${g.data?.credentialsHint}). Kosongkan jika tidak diubah.` : undefined;

  return (
    <Card className="max-w-2xl p-6">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-bold">Pembayaran non-tunai</h2>
          <p className="mt-1 text-sm text-muted">Pilih payment gateway milik bisnis Anda untuk QRIS di kasir. Tanpa gateway, kasir hanya menerima tunai.</p>
        </div>
        {g.data?.configured && <Badge tone={g.data.active ? 'success' : 'neutral'}>{g.data.active ? 'Aktif' : 'Nonaktif'}</Badge>}
      </div>
      {g.isLoading ? (
        <div className="space-y-4"><Skeleton className="h-11" /><Skeleton className="h-11" /></div>
      ) : g.error ? (
        <ErrorState message={g.error.message} onRetry={() => g.refetch()} />
      ) : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Provider" htmlFor="pg-prov">
              <Select id="pg-prov" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value as Provider })}>
                <option value="midtrans">Midtrans</option>
                <option value="xendit">Xendit</option>
                {g.data?.mockAllowed && <option value="mock">{PROVIDER_LABEL.mock}</option>}
              </Select>
            </Field>
            {f.provider !== 'mock' && (
              <Field label="Mode" htmlFor="pg-env" hint={f.provider === 'xendit' ? 'Test atau live ditentukan oleh secret key Xendit.' : undefined}>
                <Select id="pg-env" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value as 'sandbox' | 'production' })}>
                  <option value="sandbox">Sandbox (uji)</option>
                  <option value="production">Production (uang sungguhan)</option>
                </Select>
              </Field>
            )}
          </div>
          {f.provider === 'midtrans' && (
            <Field label="Server key" htmlFor="pg-sk" error={errs.fields.credentials ?? errs.fields['credentials.serverKey']} hint={keep}>
              <Input id="pg-sk" type="password" autoComplete="off" value={f.serverKey} onChange={(e) => setF({ ...f, serverKey: e.target.value })} placeholder={sameProvider ? '••••••••' : 'SB-Mid-server-…'} />
            </Field>
          )}
          {f.provider === 'xendit' && (
            <>
              <Field label="Secret API key" htmlFor="pg-xk" error={errs.fields.credentials ?? errs.fields['credentials.secretKey']} hint={keep}>
                <Input id="pg-xk" type="password" autoComplete="off" value={f.secretKey} onChange={(e) => setF({ ...f, secretKey: e.target.value })} placeholder={sameProvider ? '••••••••' : 'xnd_development_…'} />
              </Field>
              <Field label="Callback verification token" htmlFor="pg-xt" error={errs.fields['credentials.callbackToken']}>
                <Input id="pg-xt" type="password" autoComplete="off" value={f.callbackToken} onChange={(e) => setF({ ...f, callbackToken: e.target.value })} placeholder={sameProvider ? '••••••••' : ''} />
              </Field>
            </>
          )}
          {f.provider === 'mock' && (
            <Field label="Secret simulasi" htmlFor="pg-ms" error={errs.fields.credentials ?? errs.fields['credentials.secret']} hint={keep ?? 'Minimal 16 karakter.'}>
              <Input id="pg-ms" type="password" autoComplete="off" value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} />
            </Field>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
            Aktifkan QRIS di kasir
          </label>
          {g.data?.configured && g.data.webhookUrl && (
            <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">URL notifikasi (webhook)</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs">{g.data.webhookUrl}</code>
                <Button type="button" size="sm" variant="ghost" onClick={() => { navigator.clipboard.writeText(g.data!.webhookUrl!); toast.success('URL disalin'); }}><Copy className="h-4 w-4" /> Salin</Button>
              </div>
              <p className="mt-2 text-xs text-muted">{WEBHOOK_HELP[g.data.provider!]}</p>
            </div>
          )}
          <p className="flex items-start gap-2 text-xs text-muted"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" /> Kunci disimpan terenkripsi dan tidak pernah ditampilkan lagi. Pembayaran hanya dianggap lunas setelah notifikasi bertanda tangan sah dari provider.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={save.isPending}>Simpan gateway</Button>
            {g.data?.configured && <Button type="button" variant="danger" onClick={() => setConfirm(true)}>Hapus gateway</Button>}
          </div>
        </form>
      )}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Hapus payment gateway?" body="Kunci yang tersimpan dihapus dan kasir kembali hanya menerima tunai. Pembayaran yang sudah lunas tidak terpengaruh." confirmLabel="Hapus" danger loading={remove.isPending} onConfirm={() => remove.mutate()} />
    </Card>
  );
}
