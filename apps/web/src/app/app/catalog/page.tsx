'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ImagePlus, Layers, Plus, Tags, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { mediaUrl, rp } from '@/lib/sales';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface Category { id: string; name: string; sortOrder: number; status: 'active' | 'archived'; productCount: number }
interface Option { id?: string; name: string; priceDelta: number; isDefault: boolean; isAvailable: boolean }
interface Group { id: string; name: string; minSelect: number; maxSelect: number; status: string; productCount: number; options: Option[] }
interface ProductOutlet { outletId: string; priceOverride: number | null; isAvailable: boolean; isListed: boolean }
interface Product {
  id: string;
  name: string;
  sku: string;
  description: string | null;
  basePrice: number;
  imageKey: string | null;
  status: 'active' | 'archived';
  category: { id: string; name: string } | null;
  modifierGroupIds: string[];
  outlets: ProductOutlet[];
}

type Tab = 'menu' | 'groups' | 'categories';

export default function CatalogPage() {
  const me = useMe();
  const manage = can(me.data, 'catalog.manage');
  const [tab, setTab] = useState<Tab>('menu');
  const [newOpen, setNewOpen] = useState(0);
  return (
    <>
      <PageHeader
        title="Katalog"
        description="Menu, varian dan pilihan tambahan, kategori, serta harga dan status habis per outlet. Perubahan harga tidak mengubah pesanan lama."
        actions={manage && <Button variant="primary" onClick={() => setNewOpen((n) => n + 1)}><Plus className="h-4 w-4" /> {tab === 'menu' ? 'Tambah menu' : tab === 'groups' ? 'Tambah grup pilihan' : 'Tambah kategori'}</Button>}
      />
      <div className="mb-4 flex gap-1 border-b border-border" role="tablist">
        {([['menu', 'Menu', BookOpen], ['groups', 'Varian & pilihan', Layers], ['categories', 'Kategori', Tags]] as const).map(([k, l, I]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('-mb-px flex min-h-11 items-center gap-2 border-b-[3px] px-3 text-sm font-semibold', tab === k ? 'border-copper text-text' : 'border-transparent text-muted hover:text-text')}>
            <I className="h-4 w-4" aria-hidden />{l}
          </button>
        ))}
      </div>
      {tab === 'menu' && <Products manage={manage} openNew={newOpen} />}
      {tab === 'groups' && <Groups manage={manage} openNew={newOpen} />}
      {tab === 'categories' && <Categories manage={manage} openNew={newOpen} />}
    </>
  );
}

// ------------------------------------------------------------ products
function Products({ manage, openNew }: { manage: boolean; openNew: number }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [cat, setCat] = useState('');
  const list = useQuery({ queryKey: ['products', q, status, cat], queryFn: () => api.get<Product[]>(`/catalog/products?status=${status}&q=${encodeURIComponent(q)}${cat ? `&categoryId=${cat}` : ''}`), placeholderData: (p) => p });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/catalog/categories') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<Group[]>('/catalog/modifier-groups') });
  const me = useMe();
  const outlets = me.data?.tenant?.outlets ?? [];
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const lastNew = useRef(openNew);
  if (openNew !== lastNew.current) {
    lastNew.current = openNew;
    if (manage) setTimeout(() => setEditing('new'));
  }
  return (
    <Card>
      <div className="flex flex-wrap gap-3 border-b border-border p-4">
        <Input placeholder="Cari nama atau SKU" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Cari menu" />
        <Select className="w-44" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Filter kategori">
          <option value="">Semua kategori</option>
          {cats.data?.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter status">
          <option value="active">Aktif</option>
          <option value="archived">Diarsipkan</option>
          <option value="all">Semua</option>
        </Select>
      </div>
      {list.isLoading ? <TableSkeleton cols={5} /> : list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} /> : !list.data?.length ? (
        <EmptyState icon={<BookOpen className="h-8 w-8" />} title={q ? 'Tidak ada menu yang cocok' : 'Belum ada menu'} body={q ? undefined : 'Tambahkan menu pertama. Varian seperti ukuran atau panas/es dibuat di tab Varian & pilihan.'} action={manage && !q && <Button variant="primary" onClick={() => setEditing('new')}>Tambah menu</Button>} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="px-4 py-3 font-semibold">Menu</th>
                <th className="px-4 py-3 font-semibold">Kategori</th>
                <th className="px-4 py-3 font-semibold">Varian & pilihan</th>
                <th className="px-4 py-3 text-right font-semibold">Harga dasar</th>
                <th className="px-4 py-3 font-semibold">Outlet</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border border-t border-border">
              {list.data.map((p) => {
                const soldOut = p.outlets.filter((o) => !o.isAvailable).length;
                const custom = p.outlets.filter((o) => o.priceOverride !== null).length;
                return (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="grid h-10 w-[53px] shrink-0 place-items-center overflow-hidden rounded bg-surface-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {p.imageKey ? <img src={mediaUrl(p.imageKey, true)} alt="" className="h-full w-full object-cover" /> : <BookOpen className="h-4 w-4 text-muted" aria-hidden />}
                        </span>
                        <span><span className="block font-semibold">{p.name}</span><span className="font-mono text-xs text-muted">{p.sku}</span></span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">{p.category?.name ?? <span className="text-muted">—</span>}</td>
                    <td className="px-4 py-2.5 text-muted">{p.modifierGroupIds.map((id) => groups.data?.find((g) => g.id === id)?.name).filter(Boolean).join(', ') || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{rp(p.basePrice)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {p.status === 'archived' && <Badge>Diarsipkan</Badge>}
                        {soldOut > 0 && <Badge tone="danger">Habis di {soldOut}</Badge>}
                        {custom > 0 && <Badge tone="info">Harga khusus {custom}</Badge>}
                        {p.status === 'active' && !soldOut && !custom && <span className="text-muted">Semua outlet, harga dasar</span>}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">{manage && <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Ubah</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ProductDialog key={editing === 'new' ? 'new' : editing.id} product={editing === 'new' ? null : editing} categories={cats.data ?? []} groups={groups.data ?? []} outlets={outlets} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function ProductDialog({ product, categories, groups, outlets, onClose }: { product: Product | null; categories: Category[]; groups: Group[]; outlets: { id: string; name: string; code: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const [f, setF] = useState({
    name: product?.name ?? '',
    sku: product?.sku ?? '',
    categoryId: product?.category?.id ?? '',
    basePrice: product ? String(product.basePrice) : '',
    description: product?.description ?? '',
    imageKey: product?.imageKey ?? null,
    modifierGroupIds: product?.modifierGroupIds ?? [],
    status: product?.status ?? 'active',
  });
  const [po, setPo] = useState<Record<string, { price: string; isAvailable: boolean; isListed: boolean }>>(() =>
    Object.fromEntries(outlets.map((o) => {
      const r = product?.outlets.find((x) => x.outletId === o.id);
      return [o.id, { price: r?.priceOverride != null ? String(r.priceOverride) : '', isAvailable: r?.isAvailable ?? true, isListed: r?.isListed ?? true }];
    })),
  );
  const [uploading, setUploading] = useState(false);
  const upload = async (file: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/v1/media', { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? 'Upload gagal');
      setF((x) => ({ ...x, imageKey: body.key }));
      toast.success(`Foto dikompres: ${Math.round(body.originalBytes / 1024)} KB → ${Math.round(body.bytes / 1024)} KB`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload gagal');
    } finally {
      setUploading(false);
    }
  };
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: f.name,
        sku: f.sku,
        categoryId: f.categoryId || null,
        basePrice: parseInt(f.basePrice || '0', 10),
        description: f.description || null,
        imageKey: f.imageKey,
        modifierGroupIds: f.modifierGroupIds,
        ...(product ? { status: f.status } : {}),
      };
      const id = product ? (await api.patch<{ id: string }>(`/catalog/products/${product.id}`, body)).id : (await api.post<{ id: string }>('/catalog/products', body)).id;
      for (const o of outlets) {
        const cur = po[o.id]!;
        const before = product?.outlets.find((x) => x.outletId === o.id);
        const price = cur.price === '' ? null : parseInt(cur.price, 10);
        const changed = (before?.priceOverride ?? null) !== price || (before?.isAvailable ?? true) !== cur.isAvailable || (before?.isListed ?? true) !== cur.isListed;
        if (changed) await api.put(`/catalog/products/${id}/outlets/${o.id}`, { priceOverride: price, isAvailable: cur.isAvailable, isListed: cur.isListed });
      }
    },
    onSuccess: () => {
      toast.success(product ? 'Menu diperbarui' : 'Menu ditambahkan');
      qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    },
    onError: errs.handle,
  });
  return (
    <Dialog
      wide
      open
      onOpenChange={(o) => !o && onClose()}
      title={product ? `Ubah ${product.name}` : 'Tambah menu'}
      footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}
    >
      <form className="grid gap-5 md:grid-cols-[200px_minmax(0,1fr)]" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="space-y-2">
          <div className="grid aspect-[4/3] place-items-center overflow-hidden rounded-md border border-border bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {f.imageKey ? <img src={mediaUrl(f.imageKey)} alt="" className="h-full w-full object-cover" /> : <ImagePlus className="h-8 w-8 text-muted" aria-hidden />}
          </div>
          <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-border bg-raised px-3 text-sm font-semibold hover:border-muted">
            <ImagePlus className="h-4 w-4" aria-hidden />{uploading ? 'Mengunggah…' : f.imageKey ? 'Ganti foto' : 'Unggah foto'}
            <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/avif" className="sr-only" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          </label>
          {f.imageKey && <button type="button" className="w-full text-sm text-muted hover:text-text" onClick={() => setF({ ...f, imageKey: null })}>Hapus foto</button>}
          <p className="text-xs text-muted">Maks. 8 MB. Otomatis dipotong 4:3, dikompres ke WebP, metadata dibuang.</p>
        </div>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nama menu" htmlFor="p-name" error={errs.fields.name}><Input id="p-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="SKU" htmlFor="p-sku" error={errs.fields.sku} hint="Contoh: KP-01"><Input id="p-sku" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} /></Field>
            <Field label="Kategori" htmlFor="p-cat" error={errs.fields.categoryId}>
              <Select id="p-cat" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
                <option value="">Tanpa kategori</option>
                {categories.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Harga dasar (Rp)" htmlFor="p-price" error={errs.fields.basePrice}><Input id="p-price" inputMode="numeric" className="tabular-nums" value={f.basePrice} onChange={(e) => setF({ ...f, basePrice: e.target.value.replace(/\D/g, '') })} /></Field>
          </div>
          <Field label="Deskripsi" htmlFor="p-desc" error={errs.fields.description}><Input id="p-desc" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Varian & pilihan</legend>
            {groups.length ? (
              <div className="flex flex-wrap gap-2">
                {groups.filter((g) => g.status === 'active').map((g) => {
                  const on = f.modifierGroupIds.includes(g.id);
                  return (
                    <button type="button" key={g.id} aria-pressed={on} onClick={() => setF({ ...f, modifierGroupIds: on ? f.modifierGroupIds.filter((x) => x !== g.id) : [...f.modifierGroupIds, g.id] })} className={cn('min-h-10 rounded-md border px-3 text-sm font-medium', on ? 'border-shell bg-select shadow-[inset_0_0_0_1px_var(--shell)]' : 'border-border bg-raised')}>
                      {g.name}<span className="ml-1 text-xs text-muted">{g.minSelect ? 'wajib' : 'opsional'}</span>
                    </button>
                  );
                })}
              </div>
            ) : <p className="text-sm text-muted">Belum ada grup. Buat di tab Varian & pilihan.</p>}
          </fieldset>
          {outlets.length > 0 && (
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">Per outlet</legend>
              <div className="divide-y divide-border rounded-md border border-border">
                {outlets.map((o) => {
                  const v = po[o.id]!;
                  const set = (patch: Partial<typeof v>) => setPo({ ...po, [o.id]: { ...v, ...patch } });
                  return (
                    <div key={o.id} className="grid items-center gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_150px_auto_auto]">
                      <span className="font-semibold">{o.name} <span className="font-mono text-xs text-muted">{o.code}</span></span>
                      <Input aria-label={`Harga ${o.name}`} inputMode="numeric" placeholder={`Dasar ${f.basePrice ? rp(parseInt(f.basePrice, 10)) : ''}`} className="h-10 tabular-nums" value={v.price} onChange={(e) => set({ price: e.target.value.replace(/\D/g, '') })} />
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={v.isListed} onChange={(e) => set({ isListed: e.target.checked })} />Dijual</label>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={!v.isAvailable} onChange={(e) => set({ isAvailable: !e.target.checked })} />Habis</label>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}
          {product && (
            <Field label="Status" htmlFor="p-status">
              <Select id="p-status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as 'active' | 'archived' })}>
                <option value="active">Aktif</option>
                <option value="archived">Diarsipkan (tidak tampil di POS)</option>
              </Select>
            </Field>
          )}
          <button type="submit" className="hidden" />
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------ modifier groups
function Groups({ manage, openNew }: { manage: boolean; openNew: number }) {
  const list = useQuery({ queryKey: ['groups'], queryFn: () => api.get<Group[]>('/catalog/modifier-groups') });
  const [editing, setEditing] = useState<Group | 'new' | null>(null);
  const lastNew = useRef(openNew);
  if (openNew !== lastNew.current) {
    lastNew.current = openNew;
    if (manage) setTimeout(() => setEditing('new'));
  }
  return (
    <Card>
      {list.isLoading ? <TableSkeleton cols={3} /> : !list.data?.length ? (
        <EmptyState icon={<Layers className="h-8 w-8" />} title="Belum ada grup pilihan" body="Contoh: Suhu (wajib, pilih 1: Panas/Es), Ukuran, Level pedas, Topping (opsional, maks. 3)." action={manage && <Button variant="primary" onClick={() => setEditing('new')}>Tambah grup</Button>} />
      ) : (
        <div className="divide-y divide-border">
          {list.data.map((g) => (
            <div key={g.id} className="grid gap-3 p-4 sm:grid-cols-[220px_minmax(0,1fr)_auto] sm:items-center">
              <div>
                <p className="font-semibold">{g.name}</p>
                <p className="text-xs text-muted">{g.minSelect ? `Wajib · pilih ${g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`}` : `Opsional · maks. ${g.maxSelect}`} · dipakai {g.productCount} menu</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {g.options.map((o) => (
                  <span key={o.id} className={cn('inline-flex items-center gap-1.5 rounded border border-border bg-raised px-2 py-1 text-sm', !o.isAvailable && 'text-muted line-through')}>
                    {o.name}{o.priceDelta ? <span className="text-xs tabular-nums text-muted">+{rp(o.priceDelta)}</span> : null}{o.isDefault && <span className="text-xs text-muted">· default</span>}
                  </span>
                ))}
              </div>
              {manage && <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>Ubah</Button>}
            </div>
          ))}
        </div>
      )}
      {editing && <GroupDialog key={editing === 'new' ? 'new' : editing.id} group={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function GroupDialog({ group, onClose }: { group: Group | null; onClose: () => void }) {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const [name, setName] = useState(group?.name ?? '');
  const [required, setRequired] = useState(group ? group.minSelect > 0 : true);
  const [max, setMax] = useState(String(group?.maxSelect ?? 1));
  const [opts, setOpts] = useState<(Option & { price: string })[]>(group?.options.map((o) => ({ ...o, price: o.priceDelta ? String(o.priceDelta) : '' })) ?? [{ name: '', priceDelta: 0, price: '', isDefault: true, isAvailable: true }, { name: '', priceDelta: 0, price: '', isDefault: false, isAvailable: true }]);
  const save = useMutation({
    mutationFn: () => {
      const maxSelect = Math.max(1, parseInt(max || '1', 10));
      const body = {
        name,
        minSelect: required ? 1 : 0,
        maxSelect,
        options: opts.filter((o) => o.name.trim()).map((o) => ({ ...(o.id ? { id: o.id } : {}), name: o.name, priceDelta: parseInt(o.price || '0', 10), isDefault: o.isDefault, isAvailable: o.isAvailable })),
      };
      return group ? api.put(`/catalog/modifier-groups/${group.id}`, body) : api.post('/catalog/modifier-groups', body);
    },
    onSuccess: () => {
      toast.success('Grup pilihan disimpan');
      qc.invalidateQueries({ queryKey: ['groups'] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.details?.fields) {
        const f = e.details.fields;
        toast.error(Object.values(f)[0] ?? e.message);
      }
      errs.handle(e);
    },
  });
  const set = (i: number, patch: Partial<Option & { price: string }>) => setOpts(opts.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  return (
    <Dialog wide open onOpenChange={(o) => !o && onClose()} title={group ? `Ubah ${group.name}` : 'Tambah grup pilihan'} description="Varian (mis. ukuran, panas/es) dibuat sebagai grup wajib pilih 1. Topping atau tambahan dibuat opsional." footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px_140px]">
          <Field label="Nama grup" htmlFor="g-name" error={errs.fields.name}><Input id="g-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. Level pedas" /></Field>
          <Field label="Aturan" htmlFor="g-req"><Select id="g-req" value={required ? 'req' : 'opt'} onChange={(e) => setRequired(e.target.value === 'req')}><option value="req">Wajib dipilih</option><option value="opt">Opsional</option></Select></Field>
          <Field label="Maks. pilihan" htmlFor="g-max" error={errs.fields.maxSelect ?? errs.fields.minSelect}><Input id="g-max" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))} /></Field>
        </div>
        <div className="divide-y divide-border rounded-md border border-border">
          <div className="grid grid-cols-[minmax(0,1fr)_130px_80px_70px_40px] gap-2 px-3 py-2 text-xs font-semibold text-muted"><span>Pilihan</span><span>Tambahan harga</span><span>Default</span><span>Habis</span><span /></div>
          {opts.map((o, i) => (
            <div key={o.id ?? i} className="grid grid-cols-[minmax(0,1fr)_130px_80px_70px_40px] items-center gap-2 px-3 py-2">
              <Input aria-label={`Nama pilihan ${i + 1}`} className="h-10" value={o.name} onChange={(e) => set(i, { name: e.target.value })} />
              <Input aria-label={`Tambahan harga ${i + 1}`} className="h-10 tabular-nums" inputMode="numeric" placeholder="0" value={o.price} onChange={(e) => set(i, { price: e.target.value.replace(/\D/g, '') })} />
              <input type="checkbox" aria-label={`Default ${i + 1}`} className="h-4 w-4" checked={o.isDefault} onChange={(e) => set(i, { isDefault: e.target.checked })} />
              <input type="checkbox" aria-label={`Habis ${i + 1}`} className="h-4 w-4" checked={!o.isAvailable} onChange={(e) => set(i, { isAvailable: !e.target.checked })} />
              <button type="button" aria-label={`Hapus pilihan ${i + 1}`} className="grid h-10 w-10 place-items-center rounded-md text-muted hover:text-danger-text" onClick={() => setOpts(opts.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
        {errs.fields.options && <p className="text-sm text-danger-text">{errs.fields.options}</p>}
        <Button size="sm" onClick={() => setOpts([...opts, { name: '', priceDelta: 0, price: '', isDefault: false, isAvailable: true }])}><Plus className="h-4 w-4" />Tambah pilihan</Button>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------ categories
function Categories({ manage, openNew }: { manage: boolean; openNew: number }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/catalog/categories') });
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [name, setName] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const errs = useFormErrors();
  const lastNew = useRef(openNew);
  const open = (c: Category | 'new') => { errs.clear(); setName(c === 'new' ? '' : c.name); setSortOrder(c === 'new' ? String(list.data?.length ?? 0) : String(c.sortOrder)); setEditing(c); };
  if (openNew !== lastNew.current) {
    lastNew.current = openNew;
    if (manage) setTimeout(() => open('new'));
  }
  const save = useMutation({
    mutationFn: () => {
      const body = { name, sortOrder: parseInt(sortOrder || '0', 10) };
      return editing === 'new' ? api.post('/catalog/categories', body) : api.patch(`/catalog/categories/${(editing as Category).id}`, body);
    },
    onSuccess: () => { toast.success('Kategori disimpan'); setEditing(null); qc.invalidateQueries({ queryKey: ['categories'] }); },
    onError: errs.handle,
  });
  const toggle = useMutation({
    mutationFn: (c: Category) => api.patch(`/catalog/categories/${c.id}`, { status: c.status === 'active' ? 'archived' : 'active' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['categories'] }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card>
      {list.isLoading ? <TableSkeleton cols={3} /> : !list.data?.length ? (
        <EmptyState icon={<Tags className="h-8 w-8" />} title="Belum ada kategori" body="Kategori menjadi tab di layar kasir, mis. Kopi, Non-kopi, Pastry, Makanan." action={manage && <Button variant="primary" onClick={() => open('new')}>Tambah kategori</Button>} />
      ) : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th className="px-4 py-3 font-semibold">Kategori</th><th className="px-4 py-3 text-right font-semibold">Urutan</th><th className="px-4 py-3 text-right font-semibold">Menu aktif</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3" /></tr></thead>
          <tbody className="divide-y divide-border border-t border-border">
            {list.data.map((c) => (
              <tr key={c.id}>
                <td className="px-4 py-3 font-semibold">{c.name}</td>
                <td className="px-4 py-3 text-right tabular-nums">{c.sortOrder}</td>
                <td className="px-4 py-3 text-right tabular-nums">{c.productCount}</td>
                <td className="px-4 py-3"><Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{c.status === 'active' ? 'Aktif' : 'Diarsipkan'}</Badge></td>
                <td className="whitespace-nowrap px-4 py-3 text-right">{manage && <><Button size="sm" variant="ghost" onClick={() => open(c)}>Ubah</Button><Button size="sm" variant={c.status === 'active' ? 'danger' : 'secondary'} onClick={() => toggle.mutate(c)}>{c.status === 'active' ? 'Arsipkan' : 'Pulihkan'}</Button></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={editing === 'new' ? 'Tambah kategori' : 'Ubah kategori'} footer={<><Button variant="ghost" onClick={() => setEditing(null)}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label="Nama" htmlFor="c-name" error={errs.fields.name}><Input id="c-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Urutan di kasir" htmlFor="c-sort" error={errs.fields.sortOrder}><Input id="c-sort" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value.replace(/\D/g, ''))} /></Field>
          <button type="submit" className="hidden" />
        </form>
      </Dialog>
    </Card>
  );
}
