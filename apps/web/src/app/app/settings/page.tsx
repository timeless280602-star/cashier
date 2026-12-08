'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { PaymentGatewayCard } from '@/components/payment-gateway-card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Card, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

interface Profile { name: string; timezone: string; locale: string; brandColor: string; slug: string; plan: { name: string } }

export default function SettingsPage() {
  const qc = useQueryClient();
  const me = useMe();
  const t = useQuery({ queryKey: ['tenant'], queryFn: () => api.get<Profile>('/tenant') });
  const errs = useFormErrors();
  const [f, setF] = useState({ name: '', timezone: 'Asia/Jakarta', locale: 'id-ID', brandColor: '#943F2D' });
  useEffect(() => { if (t.data) setF({ name: t.data.name, timezone: t.data.timezone, locale: t.data.locale, brandColor: t.data.brandColor }); }, [t.data]);
  const save = useMutation({
    mutationFn: () => api.patch('/tenant', f),
    onSuccess: () => { toast.success('Pengaturan disimpan'); qc.invalidateQueries({ queryKey: ['tenant'] }); qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: errs.handle,
  });
  if (t.error) return <ErrorState message={t.error.message} onRetry={() => t.refetch()} />;
  return (
    <>
      <PageHeader title="Pengaturan bisnis" description="Profil yang muncul di aplikasi, struk, dan laporan." />
      <Card className="max-w-2xl p-6">
        {t.isLoading ? <div className="space-y-4"><Skeleton className="h-11" /><Skeleton className="h-11" /><Skeleton className="h-11" /></div> : (
          <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Field label="Nama bisnis" htmlFor="s-name" error={errs.fields.name}><Input id="s-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Zona waktu default" htmlFor="s-tz" error={errs.fields.timezone}>
                <Select id="s-tz" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>
                  <option value="Asia/Jakarta">WIB (Asia/Jakarta)</option><option value="Asia/Makassar">WITA (Asia/Makassar)</option><option value="Asia/Jayapura">WIT (Asia/Jayapura)</option>
                </Select>
              </Field>
              <Field label="Bahasa & format" htmlFor="s-loc" error={errs.fields.locale}>
                <Select id="s-loc" value={f.locale} onChange={(e) => setF({ ...f, locale: e.target.value })}><option value="id-ID">Indonesia</option><option value="en-US">English</option></Select>
              </Field>
            </div>
            <Field label="Warna brand" htmlFor="s-color" error={errs.fields.brandColor} hint="Dipakai untuk logo inisial dan aksen di aplikasi Anda.">
              <div className="flex items-center gap-3">
                <input type="color" aria-label="Pilih warna" value={f.brandColor} onChange={(e) => setF({ ...f, brandColor: e.target.value.toUpperCase() })} className="h-11 w-14 cursor-pointer rounded-md border border-border bg-bg" />
                <Input id="s-color" className="w-36 font-mono" value={f.brandColor} onChange={(e) => setF({ ...f, brandColor: e.target.value })} />
              </div>
            </Field>
            <p className="text-sm text-muted">Alamat bisnis: <code>{t.data?.slug}</code> · Paket {t.data?.plan.name}. Mata uang: Rupiah (IDR).</p>
            <Button type="submit" variant="primary" loading={save.isPending}>Simpan</Button>
          </form>
        )}
      </Card>
      {can(me.data, 'payments.settings') && <div className="mt-6"><PaymentGatewayCard /></div>}
    </>
  );
}
