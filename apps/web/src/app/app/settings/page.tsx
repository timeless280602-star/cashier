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
import { imagePalette } from '@/lib/appearance';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useRef } from 'react';

interface Profile { name: string; timezone: string; locale: string; brandColor: string; slug: string; plan: { name: string }; logoUrl: string | null; coverUrl: string | null }

export default function SettingsPage() {
  const qc = useQueryClient();
  const me = useMe();
  const t = useQuery({ queryKey: ['tenant'], queryFn: () => api.get<Profile>('/tenant') });
  const errs = useFormErrors();
  const [palette, setPalette] = useState<string[]>([]);
  useEffect(() => { if (t.data?.logoUrl) imagePalette(t.data.logoUrl).then(setPalette).catch(() => undefined); }, [t.data?.logoUrl]);
  const [f, setF] = useState({ name: '', timezone: 'Asia/Jakarta', locale: 'id-ID', brandColor: '#943F2D' });
  // reset only when the saved profile itself changes (not on every refetch, e.g. after a photo upload)
  useEffect(() => { if (t.data) setF({ name: t.data.name, timezone: t.data.timezone, locale: t.data.locale, brandColor: t.data.brandColor }); }, [t.data?.name, t.data?.timezone, t.data?.locale, t.data?.brandColor]); // eslint-disable-line react-hooks/exhaustive-deps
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
            <Field label="Warna brand" htmlFor="s-color" error={errs.fields.brandColor} hint="Warna tema default untuk semua orang di bisnis ini (tombol, aksen, menu QR). Tiap orang tetap bisa memilih warnanya sendiri di Tampilan.">
              <div className="flex items-center gap-3">
                <input type="color" aria-label="Pilih warna" value={f.brandColor} onChange={(e) => setF({ ...f, brandColor: e.target.value.toUpperCase() })} className="h-11 w-14 cursor-pointer rounded-md border border-border bg-bg" />
                <Input id="s-color" className="w-36 font-mono" value={f.brandColor} onChange={(e) => setF({ ...f, brandColor: e.target.value })} />
              </div>
              {palette.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="logo-palette">
                  <span className="text-xs font-semibold text-muted">Dari logo:</span>
                  {palette.map((c) => (
                    <button key={c} type="button" onClick={() => setF({ ...f, brandColor: c })} aria-label={`Pakai warna ${c}`} title={c} className="h-8 w-8 rounded-full border-2" style={{ background: c, borderColor: f.brandColor === c ? 'var(--text)' : 'transparent' }} />
                  ))}
                </div>
              )}
            </Field>
            <p className="text-sm text-muted">Alamat bisnis: <code>{t.data?.slug}</code> · Paket {t.data?.plan.name}. Mata uang: Rupiah (IDR).</p>
            <Button type="submit" variant="primary" loading={save.isPending}>Simpan</Button>
          </form>
        )}
      </Card>
      <Card className="mt-6 max-w-2xl p-6">
        <h2 className="text-base font-bold">Logo & foto</h2>
        <p className="mb-5 mt-1 text-sm text-muted">Logo muncul di aplikasi, layar kasir, dan menu QR. Foto sampul tampil di bagian atas menu QR pelanggan. JPG, PNG, WebP, HEIC hingga 8 MB; gambar diproses ulang dan metadata (lokasi) dihapus.</p>
        <div className="grid gap-6 sm:grid-cols-[160px_1fr]">
          <ImageSlot kind="logo" url={t.data?.logoUrl ?? null} onPalette={(p) => { setPalette(p); if (p[0]) { setF((v) => ({ ...v, brandColor: p[0]! })); toast.message('Warna brand diambil dari logo. Tekan Simpan untuk memakai.'); } }} />
          <ImageSlot kind="cover" url={t.data?.coverUrl ?? null} />
        </div>
      </Card>
      {can(me.data, 'payments.settings') && <div className="mt-6"><PaymentGatewayCard /></div>}
    </>
  );
}

/** Upload, replace or remove the logo (square) or the QR-menu cover photo (wide). */
function ImageSlot({ kind, url, onPalette }: { kind: 'logo' | 'cover'; url: string | null; onPalette?: (p: string[]) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['tenant'] });
    qc.invalidateQueries({ queryKey: ['me'] });
  };
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`/api/v1/media/${kind}`, { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error?.message ?? 'Upload gagal');
      toast.success(kind === 'logo' ? 'Logo diperbarui' : 'Foto sampul diperbarui');
      // refetch first: the form resets its fields from the server profile, then takes the logo colour
      await Promise.all([qc.invalidateQueries({ queryKey: ['tenant'] }), qc.invalidateQueries({ queryKey: ['me'] })]);
      if (kind === 'logo') onPalette?.(body.palette ?? []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload gagal');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/media/${kind}`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menghapus');
    } finally {
      setBusy(false);
    }
  };
  const label = kind === 'logo' ? 'Logo' : 'Foto sampul menu QR';
  return (
    <div className="grid content-start gap-2">
      <p className="text-sm font-semibold">{label}</p>
      <button type="button" onClick={() => input.current?.click()} disabled={busy} className={`group relative grid place-items-center overflow-hidden rounded-lg border border-dashed border-border bg-surface-2 hover:border-primary ${kind === 'logo' ? 'aspect-square w-40' : 'aspect-[5/2] w-full'}`} aria-label={url ? `Ganti ${label.toLowerCase()}` : `Upload ${label.toLowerCase()}`} data-testid={`upload-${kind}`}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className={`h-full w-full ${kind === 'logo' ? 'object-contain p-3' : 'object-cover'}`} />
        ) : (
          <span className="grid justify-items-center gap-1 text-sm text-muted"><ImagePlus className="h-6 w-6" aria-hidden />{busy ? 'Mengunggah…' : 'Pilih gambar'}</span>
        )}
      </button>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} data-testid={`file-${kind}`} />
      {url && (
        <button type="button" onClick={remove} disabled={busy} className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-danger-text hover:underline">
          <Trash2 className="h-4 w-4" aria-hidden />Hapus
        </button>
      )}
    </div>
  );
}
