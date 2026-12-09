'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChefHat, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { STATION_KIND_LABEL, type Station, type StationKind } from '@/lib/operations';
import { OutletSelect, useOutletChoice } from '@/components/outlet-select';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, TableSkeleton } from '@/components/ui/misc';

interface Category { id: string; name: string; status: 'active' | 'archived'; productCount: number }

/**
 * Kitchen stations of an outlet and which menu categories each one prepares. Items whose category
 * is not routed go to the default station; with no default they show on "all stations" screens.
 */
export default function KitchenPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { outletId, setOutletId, outlets } = useOutletChoice(me.data);
  const manage = can(me.data, 'floor.manage');
  const stations = useQuery({ queryKey: ['stations', outletId], queryFn: () => api.get<Station[]>(`/stations?outletId=${outletId}`), enabled: !!outletId });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/catalog/categories') });
  const [editing, setEditing] = useState<Station | 'new' | null>(null);
  const [archive, setArchive] = useState<Station | null>(null);
  const active = (stations.data ?? []).filter((s) => s.status === 'active');
  const catName = new Map((cats.data ?? []).map((c) => [c.id, c.name]));
  const routed = new Set(active.flatMap((s) => s.categoryIds));
  const unrouted = (cats.data ?? []).filter((c) => c.status === 'active' && !routed.has(c.id));
  const def = active.find((s) => s.isDefault);
  const arch = useMutation({
    mutationFn: (id: string) => api.patch(`/stations/${id}`, { status: 'archived' }),
    onSuccess: () => { toast.success('Stasiun diarsipkan'); setArchive(null); qc.invalidateQueries({ queryKey: ['stations'] }); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader
        title="Dapur & stasiun"
        description="Tentukan stasiun yang membuat tiap kategori menu. Minuman ke Bar, makanan ke Dapur: layar KDS tiap stasiun hanya menampilkan pesanannya sendiri."
        actions={<>
          <OutletSelect value={outletId} onChange={setOutletId} outlets={outlets} />
          {manage && <Button variant="primary" onClick={() => setEditing('new')} disabled={!outletId}><Plus className="h-4 w-4" /> Tambah stasiun</Button>}
        </>}
      />
      {stations.isLoading || cats.isLoading ? <Card><TableSkeleton /></Card> : stations.error ? <Card><ErrorState message={stations.error.message} onRetry={() => stations.refetch()} /></Card> : !active.length ? (
        <Card><EmptyState icon={<ChefHat className="h-8 w-8" />} title="Belum ada stasiun" body="Tanpa stasiun, semua pesanan tampil di satu layar dapur. Tambah stasiun seperti Dapur dan Bar untuk memisahkan antrean." action={manage ? <Button variant="primary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Tambah stasiun</Button> : undefined} /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card>
            <ul className="divide-y divide-border">
              {active.map((s) => (
                <li key={s.id} className="flex flex-wrap items-start gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-[family-name:var(--font-display)] text-lg font-bold">
                      {s.name} <Badge>{STATION_KIND_LABEL[s.kind]}</Badge>{s.isDefault && <Badge tone="info">Default</Badge>}
                    </p>
                    <p className="mt-2 flex flex-wrap gap-1.5 text-sm">
                      {s.categoryIds.length ? s.categoryIds.map((c) => <span key={c} className="rounded border border-border bg-surface-2 px-2 py-0.5">{catName.get(c) ?? 'Kategori'}</span>) : <span className="text-muted">{s.isDefault ? 'Menerima semua kategori yang tidak diarahkan.' : 'Belum ada kategori.'}</span>}
                    </p>
                  </div>
                  {manage && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => setEditing(s)}>Ubah</Button>
                      <Button size="sm" variant="danger" onClick={() => setArchive(s)}>Arsipkan</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <Card className="h-fit p-5 text-sm">
            <h2 className="font-[family-name:var(--font-display)] text-base font-bold">Arah pesanan</h2>
            <p className="mt-2 text-muted">
              {unrouted.length
                ? <>Kategori <b className="text-text">{unrouted.map((c) => c.name).join(', ')}</b> belum diarahkan, jadi masuk ke {def ? <b className="text-text">{def.name}</b> : 'layar “Semua stasiun” saja'}.</>
                : 'Semua kategori sudah punya stasiun.'}
            </p>
            <p className="mt-3 text-muted">Untuk mengunci layar dapur ke satu stasiun, pilih stasiunnya di <Link className="font-semibold text-primary-text underline" href="/app/devices">Perangkat</Link>.</p>
          </Card>
        </div>
      )}
      {editing && <StationDialog key={editing === 'new' ? 'new' : editing.id} outletId={outletId} station={editing === 'new' ? null : editing} stations={active} cats={(cats.data ?? []).filter((c) => c.status === 'active')} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!archive} onOpenChange={(o) => !o && setArchive(null)} title={`Arsipkan ${archive?.name}?`} body="Kategorinya kembali ke stasiun default. Pesanan yang sudah di antrean stasiun ini tetap terlihat di layar “Semua stasiun”." confirmLabel="Arsipkan" danger loading={arch.isPending} onConfirm={() => archive && arch.mutate(archive.id)} />
    </>
  );
}

function StationDialog({ outletId, station, stations, cats, onClose }: { outletId: string; station: Station | null; stations: Station[]; cats: Category[]; onClose: () => void }) {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const [form, setForm] = useState({ name: station?.name ?? '', kind: (station?.kind ?? 'kitchen') as StationKind, isDefault: station?.isDefault ?? !stations.length, categoryIds: station?.categoryIds ?? [] });
  const owner = new Map(stations.filter((s) => s.id !== station?.id).flatMap((s) => s.categoryIds.map((c) => [c, s.name] as const)));
  const save = useMutation({
    mutationFn: () => (station ? api.patch(`/stations/${station.id}`, form) : api.post('/stations', { ...form, outletId })),
    onSuccess: () => { toast.success(station ? 'Stasiun disimpan' : 'Stasiun ditambahkan'); qc.invalidateQueries({ queryKey: ['stations'] }); onClose(); },
    onError: errs.handle,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={station ? `Ubah ${station.name}` : 'Tambah stasiun'} wide footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama stasiun" htmlFor="st-name" error={errs.fields.name}><Input id="st-name" placeholder="Bar" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Jenis" htmlFor="st-kind"><Select id="st-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as StationKind })}>{Object.entries(STATION_KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
      </div>
      <label className="mt-4 flex min-h-10 items-center gap-3 text-sm">
        <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} />
        Stasiun default: menerima kategori yang belum diarahkan ke stasiun lain
      </label>
      <fieldset className="mt-4">
        <legend className="mb-2 text-sm font-semibold">Kategori yang dibuat di sini</legend>
        {!cats.length ? <p className="text-sm text-muted">Belum ada kategori menu. Buat di Katalog.</p> : (
          <div className="grid gap-1 sm:grid-cols-2">
            {cats.map((c) => (
              <label key={c.id} className="flex min-h-10 items-center gap-3 rounded-md border border-border px-3 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={form.categoryIds.includes(c.id)} onChange={(e) => setForm({ ...form, categoryIds: e.target.checked ? [...form.categoryIds, c.id] : form.categoryIds.filter((x) => x !== c.id) })} />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {owner.get(c.id) && <span className="text-xs text-muted">{form.categoryIds.includes(c.id) ? `pindah dari ${owner.get(c.id)}` : owner.get(c.id)}</span>}
              </label>
            ))}
          </div>
        )}
        {errs.fields.categoryIds && <p className="mt-1 text-sm text-danger-text">{errs.fields.categoryIds}</p>}
      </fieldset>
    </Dialog>
  );
}
