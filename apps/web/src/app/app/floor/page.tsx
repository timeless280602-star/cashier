'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Circle, Plus, RectangleHorizontal, Save, Square, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import type { FloorArea, FloorTable, TableShape } from '@/lib/operations';
import { cn } from '@/lib/utils';
import { OutletSelect, useOutletChoice } from '@/components/outlet-select';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Card, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

type Pos = { x: number; y: number };
const CELL = 30;
const MAX = 200;
const SHAPES: [TableShape, string, typeof Square][] = [['square', 'Persegi', Square], ['rect', 'Panjang', RectangleHorizontal], ['round', 'Bulat', Circle]];

/**
 * Floor plan editor (70/30): drag tables on a grid (or select one and use the arrow keys),
 * edit the selected table on the right, then save the layout in one go. The POS floor uses
 * the same coordinates.
 */
export default function FloorEditorPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { outletId, setOutletId, outlets } = useOutletChoice(me.data);
  const manage = can(me.data, 'floor.manage');
  const layout = useQuery({ queryKey: ['floor-layout', outletId], queryFn: () => api.get<FloorArea[]>(`/floor/layout?outletId=${outletId}`), enabled: !!outletId && manage });
  const [areaId, setAreaId] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [moved, setMoved] = useState<Record<string, Pos>>({});
  const [areaDlg, setAreaDlg] = useState<FloorArea | 'new' | null>(null);
  const [delArea, setDelArea] = useState<FloorArea | null>(null);
  const areas = layout.data ?? [];
  const area = areas.find((a) => a.id === areaId) ?? areas[0];
  useEffect(() => { setMoved({}); setSel(null); setAreaId(null); }, [outletId]);

  const tables = useMemo(() => (area?.tables ?? []).map((t) => ({ ...t, ...(moved[t.id] ?? {}) })), [area, moved]);
  const overlaps = useMemo(() => {
    const bad = new Set<string>();
    for (const a of tables) for (const b of tables) if (a.id < b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) { bad.add(a.id); bad.add(b.id); }
    return bad;
  }, [tables]);
  const dirty = Object.keys(moved).length;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['floor-layout'] }); qc.invalidateQueries({ queryKey: ['floor'] }); };

  const save = useMutation({
    mutationFn: () => api.put('/floor/layout', { tables: Object.entries(moved).map(([id, p]) => ({ id, ...p, w: findT(areas, id)!.w, h: findT(areas, id)!.h })) }),
    onSuccess: () => { toast.success('Denah disimpan'); setMoved({}); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const addTable = useMutation({
    mutationFn: () => {
      const spot = freeSpot(tables, 2, 2);
      return api.post<{ id: string }>('/floor/tables', { areaId: area!.id, label: nextLabel(areas, area!), seats: 4, shape: 'square', ...spot, w: 2, h: 2 });
    },
    onSuccess: (r) => { refresh(); setSel(r.id); },
    onError: (e) => toast.error(e.message),
  });
  const removeArea = useMutation({
    mutationFn: (id: string) => api.del(`/floor/areas/${id}`),
    onSuccess: () => { toast.success('Area dihapus'); setDelArea(null); setAreaId(null); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const move = (id: string, p: Pos) => {
    const t = tables.find((q) => q.id === id);
    if (!t) return;
    const x = Math.max(0, Math.min(MAX - t.w, p.x));
    const y = Math.max(0, Math.min(MAX - t.h, p.y));
    const orig = area!.tables.find((q) => q.id === id)!;
    setMoved((m) => {
      const n = { ...m };
      if (orig.x === x && orig.y === y) delete n[id];
      else n[id] = { x, y };
      return n;
    });
  };

  if (!manage) return <><PageHeader title="Denah meja" /><Card><EmptyState title="Tidak ada akses" body="Butuh izin “Kelola stasiun dapur, area, meja, dan denah”." /></Card></>;
  const selected = tables.find((t) => t.id === sel) ?? null;
  return (
    <>
      <PageHeader
        title="Denah meja"
        description="Atur area dan posisi meja seperti di ruangan. Kasir melihat denah yang sama di POS, lengkap dengan status tiap meja."
        actions={<>
          <OutletSelect value={outletId} onChange={setOutletId} outlets={outlets} />
          {dirty ? <Button onClick={() => setMoved({})}><Undo2 className="h-4 w-4" /> Batalkan</Button> : null}
          <Button variant="primary" disabled={!dirty || overlaps.size > 0} loading={save.isPending} onClick={() => save.mutate()}><Save className="h-4 w-4" /> Simpan denah{dirty ? ` (${dirty})` : ''}</Button>
        </>}
      />
      {layout.isLoading ? <Skeleton className="h-96 w-full" /> : layout.error ? <Card><ErrorState message={layout.error.message} onRetry={() => layout.refetch()} /></Card> : !areas.length ? (
        <Card><EmptyState icon={<Armchair className="h-8 w-8" />} title="Belum ada area" body="Mulai dengan area seperti “Indoor”, “Teras”, atau “Lantai 2”, lalu tambahkan meja." action={<Button variant="primary" onClick={() => setAreaDlg('new')}><Plus className="h-4 w-4" /> Tambah area</Button>} /></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
          <Card className="min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <div role="tablist" aria-label="Area" className="flex flex-wrap gap-1">
                {areas.map((a) => (
                  <button key={a.id} role="tab" aria-selected={area?.id === a.id} onClick={() => { setAreaId(a.id); setSel(null); }} className={cn('h-9 rounded-md px-3 text-sm font-semibold', area?.id === a.id ? 'bg-shell text-shell-text' : 'text-muted hover:bg-surface-2 hover:text-text')}>
                    {a.name} <span className="ml-1 text-xs opacity-70">{a.tables.length}</span>
                  </button>
                ))}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setAreaDlg('new')}><Plus className="h-4 w-4" /> Area</Button>
              <span className="ml-auto" />
              <Button size="sm" onClick={() => area && setAreaDlg(area)}>Ubah area</Button>
              <Button size="sm" variant="primary" loading={addTable.isPending} onClick={() => addTable.mutate()}><Plus className="h-4 w-4" /> Meja</Button>
            </div>
            {overlaps.size ? <p role="alert" className="border-b border-border bg-warning-bg px-4 py-2 text-sm text-warning-text">Ada meja yang bertumpuk. Geser dulu sebelum menyimpan.</p> : null}
            <Canvas tables={tables} sel={sel} overlaps={overlaps} onSelect={setSel} onMove={move} />
            <p className="border-t border-border px-4 py-2 text-xs text-muted">Seret meja untuk memindah. Pilih meja lalu pakai tombol panah untuk menggeser satu kotak.</p>
          </Card>
          <Card className="h-fit p-5">
            {selected ? (
              <TableForm key={selected.id} t={selected} onDone={refresh} onArchived={() => { setSel(null); refresh(); }} />
            ) : (
              <div className="text-sm">
                <h2 className="font-[family-name:var(--font-display)] text-base font-bold">{area?.name}</h2>
                <p className="mt-1 text-muted">{tables.length} meja · {tables.reduce((n, t) => n + t.seats, 0)} kursi</p>
                <p className="mt-4 text-muted">Pilih meja di denah untuk mengubah nomor, kursi, bentuk, dan ukurannya.</p>
              </div>
            )}
          </Card>
        </div>
      )}
      {areaDlg && <AreaDialog outletId={outletId} area={areaDlg === 'new' ? null : areaDlg} onClose={() => setAreaDlg(null)} onDelete={(a) => { setAreaDlg(null); setDelArea(a); }} onSaved={(id) => { refresh(); if (id) setAreaId(id); }} />}
      <ConfirmDialog open={!!delArea} onOpenChange={(o) => !o && setDelArea(null)} title={`Hapus area ${delArea?.name}?`} body="Area hanya bisa dihapus jika tidak punya meja." confirmLabel="Hapus area" danger loading={removeArea.isPending} onConfirm={() => delArea && removeArea.mutate(delArea.id)} />
    </>
  );
}

const findT = (areas: FloorArea[], id: string) => areas.flatMap((a) => a.tables).find((t) => t.id === id);

function freeSpot(list: FloorTable[], w: number, h: number): Pos {
  for (let y = 1; y < 40; y += h + 1)
    for (let x = 1; x < 30; x += w + 1)
      if (!list.some((t) => x < t.x + t.w && t.x < x + w && y < t.y + t.h && t.y < y + h)) return { x, y };
  return { x: 1, y: 1 + Math.max(0, ...list.map((t) => t.y + t.h)) };
}

function nextLabel(areas: FloorArea[], area: FloorArea) {
  const used = new Set(areas.flatMap((a) => a.tables.map((t) => t.label.toUpperCase())));
  const prefix = (area.name.trim()[0] ?? 'M').toUpperCase();
  for (let i = 1; i < 500; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
  return `${prefix}${Date.now() % 1000}`;
}

function Canvas({ tables, sel, overlaps, onSelect, onMove }: { tables: FloorTable[]; sel: string | null; overlaps: Set<string>; onSelect: (id: string) => void; onMove: (id: string, p: Pos) => void }) {
  const drag = useRef<{ id: string; sx: number; sy: number; x0: number; y0: number } | null>(null);
  const cols = Math.max(24, ...tables.map((t) => t.x + t.w + 2));
  const rows = Math.max(14, ...tables.map((t) => t.y + t.h + 2));
  return (
    <div className="overflow-auto bg-bg p-4">
      <div
        className="relative rounded-md border border-border bg-surface"
        style={{ width: cols * CELL, height: rows * CELL, backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)', backgroundSize: `${CELL}px ${CELL}px` }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          onMove(d.id, { x: d.x0 + Math.round((e.clientX - d.sx) / CELL), y: d.y0 + Math.round((e.clientY - d.sy) / CELL) });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {tables.map((t) => (
          <button
            key={t.id}
            aria-label={`Meja ${t.label}, ${t.seats} kursi, kolom ${t.x}, baris ${t.y}`}
            aria-pressed={sel === t.id}
            className={cn(
              'absolute flex touch-none select-none flex-col items-center justify-center border-2 bg-raised text-center leading-tight shadow-sm',
              t.shape === 'round' ? 'rounded-full' : 'rounded-lg',
              sel === t.id ? 'z-10 border-copper ring-4 ring-copper/30' : 'border-edge',
              overlaps.has(t.id) && 'border-danger bg-danger-bg',
            )}
            style={{ left: t.x * CELL, top: t.y * CELL, width: t.w * CELL, height: t.h * CELL, cursor: 'grab' }}
            onPointerDown={(e) => {
              (e.currentTarget.parentElement as HTMLElement).setPointerCapture?.(e.pointerId);
              drag.current = { id: t.id, sx: e.clientX, sy: e.clientY, x0: t.x, y0: t.y };
              onSelect(t.id);
            }}
            onKeyDown={(e) => {
              const k: Record<string, Pos> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
              const v = k[e.key];
              if (!v) return;
              e.preventDefault();
              onSelect(t.id);
              onMove(t.id, { x: t.x + v.x, y: t.y + v.y });
            }}
          >
            <span className="font-[family-name:var(--font-display)] text-base font-extrabold">{t.label}</span>
            <span className="text-[11px] text-muted">{t.seats} kursi</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function TableForm({ t, onDone, onArchived }: { t: FloorTable; onDone: () => void; onArchived: () => void }) {
  const errs = useFormErrors();
  const [f, setF] = useState({ label: t.label, seats: String(t.seats), shape: t.shape, w: String(t.w), h: String(t.h) });
  const [ask, setAsk] = useState(false);
  const save = useMutation({
    mutationFn: () => api.patch(`/floor/tables/${t.id}`, { label: f.label, seats: Number(f.seats), shape: f.shape, w: Number(f.w), h: Number(f.h), x: t.x, y: t.y }),
    onSuccess: () => { toast.success(`Meja ${f.label} disimpan`); onDone(); },
    onError: errs.handle,
  });
  const archive = useMutation({
    mutationFn: () => api.patch(`/floor/tables/${t.id}`, { status: 'archived' }),
    onSuccess: () => { toast.success(`Meja ${t.label} diarsipkan`); onArchived(); },
    onError: (e) => { toast.error(e instanceof ApiError ? e.message : 'Gagal'); setAsk(false); },
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h2 className="font-[family-name:var(--font-display)] text-base font-bold">Meja {t.label}</h2>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Nomor meja" htmlFor="t-label" error={errs.fields.label}><Input id="t-label" value={f.label} maxLength={12} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
        <Field label="Kursi" htmlFor="t-seats" error={errs.fields.seats}><Input id="t-seats" type="number" min={1} max={50} value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} /></Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-semibold">Bentuk</legend>
        <div className="grid grid-cols-3 gap-1.5">
          {SHAPES.map(([k, l, I]) => (
            <button type="button" key={k} aria-pressed={f.shape === k} onClick={() => setF({ ...f, shape: k, ...(k === 'rect' && f.w === f.h ? { w: String(Number(f.h) * 2) } : {}) })} className={cn('flex h-11 items-center justify-center gap-1.5 rounded-md border text-sm font-semibold', f.shape === k ? 'border-shell bg-shell text-shell-text' : 'border-border bg-raised')}>
              <I className="h-4 w-4" />{l}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Lebar (kotak)" htmlFor="t-w" error={errs.fields.w}><Input id="t-w" type="number" min={1} max={20} value={f.w} onChange={(e) => setF({ ...f, w: e.target.value })} /></Field>
        <Field label="Tinggi (kotak)" htmlFor="t-h" error={errs.fields.h}><Input id="t-h" type="number" min={1} max={20} value={f.h} onChange={(e) => setF({ ...f, h: e.target.value })} /></Field>
      </div>
      <Button type="submit" variant="primary" className="w-full" loading={save.isPending}>Simpan meja</Button>
      {ask ? (
        <div className="rounded-md bg-danger-bg p-3 text-sm">
          <p>Arsipkan Meja {t.label}? Riwayat pesanannya tetap tersimpan.</p>
          <div className="mt-2 flex gap-2"><Button size="sm" variant="danger" loading={archive.isPending} onClick={() => archive.mutate()}>Ya, arsipkan</Button><Button size="sm" variant="ghost" onClick={() => setAsk(false)}>Batal</Button></div>
        </div>
      ) : (
        <Button type="button" variant="ghost" className="w-full" onClick={() => setAsk(true)}><Trash2 className="h-4 w-4" /> Arsipkan meja</Button>
      )}
    </form>
  );
}

function AreaDialog({ outletId, area, onClose, onSaved, onDelete }: { outletId: string; area: FloorArea | null; onClose: () => void; onSaved: (id?: string) => void; onDelete: (a: FloorArea) => void }) {
  const errs = useFormErrors();
  const [name, setName] = useState(area?.name ?? '');
  const save = useMutation({
    mutationFn: () => (area ? api.patch<{ id: string }>(`/floor/areas/${area.id}`, { name }) : api.post<{ id: string }>('/floor/areas', { outletId, name })),
    onSuccess: (r) => { toast.success(area ? 'Area disimpan' : 'Area ditambahkan'); onSaved(r?.id); onClose(); },
    onError: errs.handle,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={area ? `Ubah ${area.name}` : 'Tambah area'} footer={<>
      {area && <Button variant="danger" className="mr-auto" onClick={() => onDelete(area)}>Hapus area</Button>}
      <Button variant="ghost" onClick={onClose}>Batal</Button>
      <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button>
    </>}>
      <Field label="Nama area" htmlFor="a-name" error={errs.fields.name}><Input id="a-name" placeholder="Indoor" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
    </Dialog>
  );
}
