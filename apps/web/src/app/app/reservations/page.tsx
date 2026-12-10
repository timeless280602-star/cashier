'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, qs, type Outlet, type Page } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { RESERVATION_LABEL, type FloorArea, type Reservation } from '@/lib/operations';
import { useLive } from '@/lib/realtime';
import { OutletSelect, useOutletChoice } from '@/components/outlet-select';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, TableSkeleton } from '@/components/ui/misc';

/** YYYY-MM-DD of an instant in a time zone */
const dayIn = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
const timeIn = (d: string | Date, tz: string) => new Date(d).toLocaleTimeString('id-ID', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
/** local wall time in a zone → ISO instant with offset */
function zonedIso(date: string, time: string, tz: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess - (asUtc - guess)).toISOString();
}
const shiftDay = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Reservations of one outlet for one day. A table can never be double-booked for overlapping
 * times (the database refuses it); seating a guest opens their table on the POS floor.
 */
export default function ReservationsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { outletId, setOutletId, outlets } = useOutletChoice(me.data);
  const outletList = useQuery({ queryKey: ['outlets-tz'], queryFn: () => api.get<Page<Outlet>>('/outlets?pageSize=100') });
  const tz = outletList.data?.items.find((o) => o.id === outletId)?.timezone ?? me.data?.tenant?.timezone ?? 'Asia/Jakarta';
  const [date, setDate] = useState('');
  useEffect(() => { if (!date) setDate(dayIn(new Date(), tz)); }, [tz, date]);
  const list = useQuery({ queryKey: ['reservations', outletId, date], queryFn: () => api.get<Reservation[]>(`/reservations${qs({ outletId, date })}`), enabled: !!outletId && !!date });
  const floor = useQuery({ queryKey: ['floor-layout', outletId], queryFn: () => api.get<FloorArea[]>(`/floor/layout?outletId=${outletId}`), enabled: !!outletId && can(me.data, 'floor.manage') });
  const floorPos = useQuery({ queryKey: ['floor-pos', outletId], queryFn: () => api.get<FloorArea[]>(`/floor?outletId=${outletId}`), enabled: !!outletId && !can(me.data, 'floor.manage') && can(me.data, 'pos.access') });
  const tables = (floor.data ?? floorPos.data ?? []).flatMap((a) => a.tables.map((t) => ({ id: t.id, label: t.label, seats: t.seats, area: a.name })));
  useLive(outletId || undefined, (e) => { if (e.topic === 'reservations' || e.topic === 'floor' || e.topic === '*') qc.invalidateQueries({ queryKey: ['reservations'] }); });
  const [editing, setEditing] = useState<Reservation | 'new' | null>(null);
  const rows = list.data ?? [];
  const sum = useMemo(() => ({ booked: rows.filter((r) => r.status === 'booked').length, guests: rows.filter((r) => r.status === 'booked' || r.status === 'seated').reduce((n, r) => n + r.partySize, 0) }), [rows]);

  const status = useMutation({
    mutationFn: ({ r, to }: { r: Reservation; to: 'cancelled' | 'no_show' | 'booked' }) => api.patch(`/reservations/${r.id}`, { status: to }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reservations'] }),
    onError: (e) => toast.error(e.message),
  });
  const seat = useMutation({
    mutationFn: (r: Reservation) => api.post('/table-sessions', { tableId: r.tableId, guestCount: r.partySize, reservationId: r.id }),
    onSuccess: (_d, r) => { toast.success(`${r.customerName} duduk di Meja ${r.tableLabel}`); qc.invalidateQueries({ queryKey: ['reservations'] }); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Gagal'),
  });
  const today = dayIn(new Date(), tz);

  return (
    <>
      <PageHeader
        title="Reservasi"
        description="Catat reservasi per hari. Meja yang sudah dipesan tidak bisa dipesan lagi di jam yang bertabrakan."
        actions={<>
          <OutletSelect value={outletId} onChange={setOutletId} outlets={outlets} />
          <Button variant="primary" onClick={() => setEditing('new')} disabled={!outletId}><Plus className="h-4 w-4" /> Reservasi baru</Button>
        </>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button size="sm" aria-label="Hari sebelumnya" onClick={() => setDate(shiftDay(date, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <Input type="date" aria-label="Tanggal" className="h-9 w-auto" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <Button size="sm" aria-label="Hari berikutnya" onClick={() => setDate(shiftDay(date, 1))}><ChevronRight className="h-4 w-4" /></Button>
        {date !== today && <Button size="sm" variant="ghost" onClick={() => setDate(today)}>Hari ini</Button>}
        <p className="ml-auto text-sm text-muted"><b className="text-text">{sum.booked}</b> menunggu · <b className="text-text">{sum.guests}</b> tamu</p>
      </div>
      <Card>
        {list.isLoading || !date ? <TableSkeleton /> : list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} /> : !rows.length ? (
          <EmptyState icon={<CalendarClock className="h-8 w-8" />} title="Tidak ada reservasi" body="Belum ada reservasi di tanggal ini." action={<Button variant="primary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Reservasi baru</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="px-4 py-3 font-semibold">Jam</th><th className="px-4 py-3 font-semibold">Tamu</th><th className="px-4 py-3 text-right font-semibold">Orang</th><th className="px-4 py-3 font-semibold">Meja</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3" /></tr></thead>
              <tbody className="divide-y divide-border border-t border-border">
                {rows.map((r) => (
                  <tr key={r.id} className={r.status === 'cancelled' || r.status === 'no_show' ? 'text-muted' : ''}>
                    <td className="whitespace-nowrap px-4 py-3 font-semibold tabular-nums">{timeIn(r.startsAt, tz)}–{timeIn(r.endsAt, tz)}</td>
                    <td className="px-4 py-3"><p className="font-semibold">{r.customerName}</p><p className="text-xs text-muted">{[r.phone, r.note].filter(Boolean).join(' · ')}</p></td>
                    <td className="px-4 py-3 text-right tabular-nums">{r.partySize}</td>
                    <td className="px-4 py-3">{r.tableLabel ? `Meja ${r.tableLabel}` : <span className="text-muted">Belum dipilih</span>}</td>
                    <td className="px-4 py-3"><Badge tone={RESERVATION_LABEL[r.status][1]}>{RESERVATION_LABEL[r.status][0]}</Badge></td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        {r.status === 'booked' && (
                          <>
                            {r.tableId && date === today && <Button size="sm" variant="primary" loading={seat.isPending && seat.variables?.id === r.id} onClick={() => seat.mutate(r)}>Dudukkan</Button>}
                            <Button size="sm" onClick={() => setEditing(r)}>Ubah</Button>
                            <Button size="sm" variant="ghost" onClick={() => status.mutate({ r, to: 'no_show' })}>Tidak datang</Button>
                            <Button size="sm" variant="danger" onClick={() => status.mutate({ r, to: 'cancelled' })}>Batalkan</Button>
                          </>
                        )}
                        {(r.status === 'cancelled' || r.status === 'no_show') && <Button size="sm" variant="ghost" onClick={() => status.mutate({ r, to: 'booked' })}>Pulihkan</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <ReservationDialog key={editing === 'new' ? 'new' : editing.id} outletId={outletId} tz={tz} date={date} r={editing === 'new' ? null : editing} tables={tables} onClose={() => setEditing(null)} />}
    </>
  );
}

function ReservationDialog({ outletId, tz, date, r, tables, onClose }: { outletId: string; tz: string; date: string; r: Reservation | null; tables: { id: string; label: string; seats: number; area: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const errs = useFormErrors();
  const [f, setF] = useState({
    customerName: r?.customerName ?? '',
    phone: r?.phone ?? '',
    partySize: String(r?.partySize ?? 2),
    date: r ? dayIn(new Date(r.startsAt), tz) : date,
    time: r ? timeIn(r.startsAt, tz).replace('.', ':') : '19:00',
    durationMin: String(r?.durationMin ?? 90),
    tableId: r?.tableId ?? '',
    note: r?.note ?? '',
  });
  const party = Number(f.partySize || 1);
  const fit = tables.filter((t) => t.seats * 2 >= party).sort((a, b) => Number(a.seats < party) - Number(b.seats < party) || a.seats - b.seats);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        customerName: f.customerName,
        phone: f.phone.trim() || null,
        partySize: Number(f.partySize),
        startsAt: zonedIso(f.date, f.time, tz),
        durationMin: Number(f.durationMin),
        tableId: f.tableId || null,
        note: f.note.trim() || null,
      };
      return r ? api.patch(`/reservations/${r.id}`, body) : api.post('/reservations', { ...body, outletId });
    },
    onSuccess: () => { toast.success(r ? 'Reservasi disimpan' : 'Reservasi dicatat'); qc.invalidateQueries({ queryKey: ['reservations'] }); onClose(); },
    onError: errs.handle,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={r ? `Ubah reservasi ${r.customerName}` : 'Reservasi baru'} footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama tamu" htmlFor="r-name" error={errs.fields.customerName}><Input id="r-name" value={f.customerName} onChange={(e) => setF({ ...f, customerName: e.target.value })} autoFocus /></Field>
        <Field label="Nomor HP (opsional)" htmlFor="r-phone" error={errs.fields.phone}><Input id="r-phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Jumlah orang" htmlFor="r-size" error={errs.fields.partySize}><Input id="r-size" type="number" min={1} max={200} value={f.partySize} onChange={(e) => setF({ ...f, partySize: e.target.value })} /></Field>
        <Field label="Durasi" htmlFor="r-dur" error={errs.fields.durationMin}><Select id="r-dur" value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })}>{[60, 90, 120, 150, 180, 240].map((m) => <option key={m} value={m}>{m >= 60 ? `${Math.floor(m / 60)} jam${m % 60 ? ` ${m % 60} menit` : ''}` : `${m} menit`}</option>)}</Select></Field>
        <Field label="Tanggal" htmlFor="r-date" error={errs.fields.startsAt}><Input id="r-date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Jam datang" htmlFor="r-time"><Input id="r-time" type="time" step={900} value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label="Meja" htmlFor="r-table" error={errs.fields.tableId} hint={tables.length ? `${fit.filter((t) => t.seats >= party).length} meja muat ${party} orang` : 'Belum ada denah meja'}>
          <Select id="r-table" value={f.tableId} onChange={(e) => setF({ ...f, tableId: e.target.value })}>
            <option value="">Pilih nanti</option>
            {fit.map((t) => <option key={t.id} value={t.id}>Meja {t.label} · {t.seats} kursi · {t.area}{t.seats < party ? ' · tambah kursi' : ''}</option>)}
          </Select>
        </Field>
        <Field label="Catatan (opsional)" htmlFor="r-note" error={errs.fields.note}><Input id="r-note" placeholder="Ulang tahun, kursi bayi…" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}
