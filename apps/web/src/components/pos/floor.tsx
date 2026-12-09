'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, CalendarClock, Combine, MoveRight, Plus, Receipt, Scissors, Minus, DoorClosed, Users } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { hhmm, useNow, type FloorArea, type FloorTable, type TableSession } from '@/lib/operations';
import { orderNo, PAYMENT_LABEL, rp, type OrderDetail } from '@/lib/sales';
import { usePos } from './context';
import { Modal } from './dialogs';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const ITEM_ST: Record<string, string> = { pending: 'Antre', preparing: 'Dibuat', ready: 'Siap', cancelled: 'Batal' };

function useFloor() {
  return useQuery({ queryKey: ['floor'], queryFn: () => api.get<FloorArea[]>('/floor'), refetchInterval: 20_000 });
}

/**
 * Table floor inside the POS (70/30): the outlet's areas as a spatial plan, each table showing its
 * state (free, seated with guests/time/amount due, food ready, reservation soon). Selecting a table
 * opens the inspector on the right. On narrow screens the plan becomes a list.
 */
export function FloorPane() {
  const x = usePos();
  const floor = useFloor();
  const now = useNow(15_000);
  const [area, setArea] = useState<string | null>(null);
  const areas = floor.data ?? [];
  const cur = areas.find((a) => a.id === area) ?? areas[0];
  const all = areas.flatMap((a) => a.tables);
  const busy = all.filter((t) => t.session).length;

  return (
    <main className="F" aria-label="Denah meja">
      <div className="astrip">
        <h1 className="h">Meja</h1>
        <div className="meta">
          <span><Armchair size={16} {...IC} />{busy} terisi · {all.length - busy} kosong</span>
        </div>
      </div>
      {floor.isLoading ? (
        <p className="muted" style={{ padding: 24 }}>Memuat denah…</p>
      ) : floor.error ? (
        <div className="empty"><b>Denah gagal dimuat</b><span>{floor.error.message}</span><button className="btn" onClick={() => floor.refetch()}>Coba lagi</button></div>
      ) : !all.length ? (
        <div className="empty" style={{ flex: 1 }}>
          <Armchair size={36} {...IC} />
          <div><b>Belum ada denah meja</b><div>Manager mengatur area dan meja di back-office: Denah meja.</div></div>
        </div>
      ) : (
        <>
          <div className="fbar">
            {areas.length > 1 && (
              <div className="seg" role="group" aria-label="Area">
                {areas.map((a) => (
                  <button key={a.id} aria-pressed={cur?.id === a.id} onClick={() => setArea(a.id)}>
                    {a.name} <small className="num">{a.tables.filter((t) => t.session).length}/{a.tables.length}</small>
                  </button>
                ))}
              </div>
            )}
            <div className="legend" aria-hidden>
              <span><i className="lfree" />Kosong</span>
              <span><i className="lbusy" />Terisi</span>
              <span><i className="lready" />Pesanan siap</span>
              <span><i className="lres" />Reservasi</span>
            </div>
          </div>
          {cur && <Plane tables={cur.tables} now={now} selected={x.tableSel} onPick={(t) => x.setTableSel(t.id)} />}
          <div className="flist">
            {all.map((t) => (
              <button key={t.id} className={t.session ? 'busy' : ''} onClick={() => x.setTableSel(t.id)}>
                <span>Meja {t.label}</span>
                <span className="num">{t.session ? `${t.session.guestCount} tamu · ${rp(t.session.due)}` : `${t.seats} kursi`}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </main>
  );
}

/** Spatial plan; positions are grid cells, scaled to the pane width. */
export function Plane({ tables, now, selected, onPick }: { tables: FloorTable[]; now: number; selected: string | null; onPick: (t: FloorTable) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const cols = Math.max(16, ...tables.map((t) => t.x + t.w + 1));
  const rows = Math.max(10, ...tables.map((t) => t.y + t.h + 1));
  const cell = Math.max(22, Math.min(48, Math.floor((width - 40) / cols)));
  return (
    <div className="canvas" ref={ref}>
      <div className="plane" style={{ width: cols * cell, height: rows * cell, backgroundSize: `${cell}px ${cell}px` }}>
        {tables.map((t) => {
          const s = t.session;
          const cls = ['tb', t.shape === 'round' ? 'round' : '', s ? 'busy' : '', s?.ready ? 'ready' : '', !s && t.reservation ? 'res' : ''].filter(Boolean).join(' ');
          const desc = (s ? `${s.guestCount} tamu, ${sinceShort(s.openedAt, now)}, sisa ${rp(s.due)}` : t.reservation ? `reservasi ${hhmm(t.reservation.startsAt)} atas nama ${t.reservation.customerName}` : `kosong, ${t.seats} kursi`) + (t.selfOrdersWaiting ? `, ${t.selfOrdersWaiting} pesanan QR belum bayar` : '');
          return (
            <button
              key={t.id}
              className={cls}
              aria-pressed={selected === t.id}
              aria-label={`Meja ${t.label}, ${desc}`}
              style={{ left: t.x * cell, top: t.y * cell, width: t.w * cell, height: t.h * cell }}
              onClick={() => onPick(t)}
            >
              <span className="tl">{t.label}</span>
              {s ? (
                <>
                  <small><Users size={12} {...IC} />{s.guestCount} · {sinceShort(s.openedAt, now)}</small>
                  {t.h * cell >= 70 && <small className="num">{s.due ? rp(s.due) : 'Lunas'}</small>}
                </>
              ) : t.reservation ? (
                <small>{hhmm(t.reservation.startsAt)} · {t.reservation.partySize} org</small>
              ) : (
                <small>{t.seats} kursi</small>
              )}
              {s?.ready && <span className="tdot">Siap</span>}
              {!!t.selfOrdersWaiting && <span className="tqr" title="Pesan lewat QR, belum bayar">QR {t.selfOrdersWaiting}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const sinceShort = (from: string, now: number) => {
  const m = Math.floor((now - new Date(from).getTime()) / 60_000);
  return m < 60 ? `${Math.max(0, m)} mnt` : `${Math.floor(m / 60)} j ${m % 60} m`;
};

// ------------------------------------------------------------------ inspector
export function TableInspector() {
  const x = usePos();
  const floor = useFloor();
  const all = useMemo(() => (floor.data ?? []).flatMap((a) => a.tables), [floor.data]);
  const t = all.find((q) => q.id === x.tableSel) ?? null;
  return (
    <aside className={`ti${t ? ' open' : ''}`} aria-label="Detail meja">
      {!t ? <NoTable tables={all} /> : t.session ? <Seated key={t.session.id} t={t} tables={all} /> : <FreeTable key={t.id} t={t} />}
    </aside>
  );
}

function NoTable({ tables }: { tables: FloorTable[] }) {
  const soon = tables.filter((t) => t.reservation && !t.session).sort((a, b) => +new Date(a.reservation!.startsAt) - +new Date(b.reservation!.startsAt));
  const ready = tables.filter((t) => t.session?.ready);
  const x = usePos();
  return (
    <>
      <div className="tih"><span className="no">Pilih meja</span><span className="sub">Ketuk meja di denah untuk membuka, menambah pesanan, atau membayar.</span></div>
      <div className="tib">
        {ready.length ? (
          <section>
            <p className="kh" style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink2)', margin: '0 0 6px' }}>PESANAN SIAP DIANTAR</p>
            <div className="pick">{ready.map((t) => <button key={t.id} onClick={() => x.setTableSel(t.id)}>{t.label}</button>)}</div>
          </section>
        ) : null}
        {soon.length ? (
          <section>
            <p className="kh" style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink2)', margin: '0 0 6px' }}>RESERVASI BERIKUTNYA</p>
            {soon.map((t) => (
              <button key={t.id} className="resv" style={{ width: '100%', textAlign: 'left', marginBottom: 6 }} onClick={() => x.setTableSel(t.id)}>
                <b>{hhmm(t.reservation!.startsAt)} · Meja {t.label}</b>
                <span>{t.reservation!.customerName} · {t.reservation!.partySize} orang</span>
              </button>
            ))}
          </section>
        ) : null}
        {!ready.length && !soon.length ? <div className="empty"><Armchair size={32} {...IC} /><span>Belum ada meja yang perlu perhatian.</span></div> : null}
      </div>
    </>
  );
}

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="qty" role="group" aria-label={label}>
      <button aria-label="Kurangi" disabled={value <= min} onClick={() => onChange(value - 1)}><Minus size={18} {...IC} /></button>
      <output className="num" aria-live="polite">{value}</output>
      <button aria-label="Tambah" disabled={value >= max} onClick={() => onChange(value + 1)}><Plus size={18} {...IC} /></button>
    </div>
  );
}

function FreeTable({ t }: { t: FloorTable }) {
  const x = usePos();
  const qc = useQueryClient();
  const [guests, setGuests] = useState(Math.min(2, t.seats));
  const [busy, setBusy] = useState(false);
  const open = async (reservationId?: string, count = guests) => {
    setBusy(true);
    try {
      const s = await api.post<TableSession>('/table-sessions', { tableId: t.id, guestCount: count, ...(reservationId ? { reservationId } : {}) });
      qc.setQueryData(['table-session', s.id], s);
      await qc.invalidateQueries({ queryKey: ['floor'] });
      toast.success(`Meja ${t.label} dibuka`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Gagal membuka meja');
      qc.invalidateQueries({ queryKey: ['floor'] });
    } finally {
      setBusy(false);
    }
  };
  const r = t.reservation;
  return (
    <>
      <div className="tih">
        <span className="no">Meja {t.label}</span>
        <span className="sub"><span>{t.seats} kursi</span><span className="badge b-neu b-sq"><i />Kosong</span></span>
      </div>
      <div className="tib">
        {r && (
          <div className="resv">
            <b><CalendarClock size={14} {...IC} /> Reservasi {hhmm(r.startsAt)}</b>
            <span>{r.customerName} · {r.partySize} orang</span>
            <button className="btn sm" disabled={busy} onClick={() => open(r.id, Math.min(200, r.partySize))}>Dudukkan {r.customerName}</button>
          </div>
        )}
        <div className="guests">
          <span>Jumlah tamu</span>
          <Stepper value={guests} min={1} max={200} onChange={setGuests} label="Jumlah tamu" />
        </div>
        {guests > t.seats && <p className="muted" style={{ margin: 0, fontSize: 13 }}>Lebih dari {t.seats} kursi meja ini. Pertimbangkan menggabung meja.</p>}
      </div>
      <div className="tif">
        <button className="btn pri" style={{ minHeight: 52 }} disabled={busy} onClick={() => open()}>Buka meja {t.label}</button>
        <button className="btn ghost" onClick={() => x.setTableSel(null)}>Tutup panel</button>
      </div>
    </>
  );
}

type Mode = null | 'move' | 'merge' | 'close';

function Seated({ t, tables }: { t: FloorTable; tables: FloorTable[] }) {
  const x = usePos();
  const qc = useQueryClient();
  const now = useNow(30_000);
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const sid = t.session!.id;
  const q = useQuery({ queryKey: ['table-session', sid], queryFn: () => api.get<TableSession>(`/table-sessions/${sid}`), refetchInterval: 30_000 });
  const s = q.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['floor'] });
    qc.invalidateQueries({ queryKey: ['table-session'] });
  };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      setMode(null);
      refresh();
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Gagal');
      refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const live = (s?.orders ?? []).filter((o) => o.fulfillmentStatus !== 'cancelled');
  const unpaid = live.filter((o) => o.due > 0);

  const payAll = async () => {
    if (!s) return;
    const fresh = unpaid.filter((o) => o.paidTotal === 0);
    if (unpaid.length === 1 || fresh.length < 2) return x.setModal({ k: 'pay', target: unpaid[0]! });
    setBusy(true);
    try {
      const merged = await api.post<OrderDetail>(`/orders/${fresh[0]!.id}/merge`, { orderIds: fresh.slice(1).map((o) => o.id) });
      refresh();
      x.setModal({ k: 'pay', target: merged });
    } catch (e) {
      toast.error(`${e instanceof ApiError ? e.message : 'Gagal menggabung tagihan'} Bayar per pesanan di bawah.`);
    } finally {
      setBusy(false);
    }
  };

  if (!s) return <div className="tib"><p className="muted">{q.error ? q.error.message : 'Memuat meja…'}</p></div>;
  const free = tables.filter((o) => !o.session && o.id !== t.id);
  const others = tables.filter((o) => o.session && o.id !== t.id);
  return (
    <>
      <div className="tih">
        <span className="no">Meja {s.table.label}</span>
        <span className="sub">
          <span><Users size={13} {...IC} /> {s.guestCount} tamu</span>
          <span>Dibuka {hhmm(s.openedAt)} · {sinceShort(s.openedAt, now)}</span>
          <span className={`badge b-sq ${s.bill.due ? 'b-warn' : 'b-ok'}`}><i />{s.bill.due ? 'Belum lunas' : live.length ? 'Lunas' : 'Belum pesan'}</span>
        </span>
      </div>
      <div className="tib">
        {mode === 'move' ? (
          <PickTables title="Pindah ke meja kosong" list={free} empty="Tidak ada meja kosong." onPick={(o) => act(() => api.post(`/table-sessions/${sid}/move`, { toTableId: o.id }), `Pindah ke Meja ${o.label}`).then((ok) => ok && x.setTableSel(o.id))} onCancel={() => setMode(null)} />
        ) : mode === 'merge' ? (
          <PickTables title={`Gabungkan Meja ${s.table.label} ke meja`} list={others} empty="Tidak ada meja lain yang terisi." onPick={(o) => act(() => api.post(`/table-sessions/${sid}/merge`, { intoSessionId: o.session!.id }), `Meja ${s.table.label} digabung ke Meja ${o.label}`).then((ok) => ok && x.setTableSel(o.id))} onCancel={() => setMode(null)} />
        ) : !live.length ? (
          <div className="empty"><Receipt size={32} {...IC} /><span>Belum ada pesanan. Ketuk “Tambah pesanan”.</span></div>
        ) : (
          live.map((o, i) => (
            <section className="round" key={o.id} aria-label={`Ronde ${i + 1}, ${orderNo(o.number)}`}>
              <header>
                <b className="num">{orderNo(o.number)}</b>
                <span className="muted">{hhmm(o.createdAt)}</span>
                <span className={`badge b-sq ${PAYMENT_LABEL[o.paymentStatus][1] === 'success' ? 'b-ok' : PAYMENT_LABEL[o.paymentStatus][1] === 'warning' ? 'b-warn' : 'b-neu'}`}><i />{PAYMENT_LABEL[o.paymentStatus][0]}</span>
                <span className="num r">{rp(o.total)}</span>
              </header>
              <ul>
                {o.items.map((it) => (
                  <li key={it.id}>
                    <span className="num">{it.qty}×</span>
                    <span>{it.name}{it.modifiers.length ? <small className="muted" style={{ display: 'block', fontSize: 11 }}>{it.modifiers.map((m) => m.name).join(' · ')}</small> : null}</span>
                    <span className={`st ${it.status}`}>{o.sentToKitchenAt ? ITEM_ST[it.status] : 'Belum dikirim'}</span>
                  </li>
                ))}
              </ul>
              {o.due > 0 && (
                <footer>
                  <button className="btn sm" onClick={() => x.setModal({ k: 'pay', target: o })}>Bayar {rp(o.due)}</button>
                  {o.paidTotal === 0 && o.items.reduce((n, it) => n + it.qty, 0) > 1 && <button className="btn sm" onClick={() => x.setModal({ k: 'split', order: o })}><Scissors size={14} {...IC} />Pisah tagihan</button>}
                </footer>
              )}
            </section>
          ))
        )}
      </div>
      <div className="tif">
        <div className="ledger">
          <div><span className="lk">Total meja</span><span className="num">{rp(s.bill.total)}</span></div>
          {s.bill.paid ? <div><span className="lk">Dibayar</span><span className="num">{rp(s.bill.paid)}</span></div> : null}
        </div>
        <div className="total"><span>Sisa tagihan</span><strong className="num" data-testid="table-due">{rp(s.bill.due)}</strong></div>
        <button className="btn pri" style={{ minHeight: 52 }} onClick={() => x.startRound({ sessionId: s.id, label: s.table.label })}><Plus size={18} {...IC} />Tambah pesanan</button>
        <div className="g3">
          <button className="btn" disabled={busy || !unpaid.length} onClick={payAll}>Bayar semua</button>
          <button className="btn" disabled={busy} aria-pressed={mode === 'move'} onClick={() => setMode(mode === 'move' ? null : 'move')}><MoveRight size={16} {...IC} />Pindah</button>
          <button className="btn" disabled={busy} aria-pressed={mode === 'merge'} onClick={() => setMode(mode === 'merge' ? null : 'merge')}><Combine size={16} {...IC} />Gabung</button>
        </div>
        {mode === 'close' ? (
          <div className="confirm" role="alertdialog" aria-label="Tutup meja">
            <span>Tutup Meja {s.table.label}? Pesanan selesai dan meja jadi kosong.</span>
            <button className="btn sm danger" disabled={busy} onClick={() => act(() => api.post(`/table-sessions/${sid}/close`), `Meja ${s.table.label} ditutup`).then((ok) => ok && x.setTableSel(null))}>Ya, tutup</button>
            <button className="btn sm" onClick={() => setMode(null)}>Batal</button>
          </div>
        ) : (
          <button className="btn" disabled={busy || s.bill.due > 0} title={s.bill.due > 0 ? 'Lunasi tagihan sebelum menutup meja' : undefined} onClick={() => setMode('close')}>
            <DoorClosed size={16} {...IC} />{s.bill.due > 0 ? `Lunasi ${rp(s.bill.due)} untuk menutup` : 'Tutup meja'}
          </button>
        )}
      </div>
    </>
  );
}

function PickTables({ title, list, empty, onPick, onCancel }: { title: string; list: FloorTable[]; empty: string; onPick: (t: FloorTable) => void; onCancel: () => void }) {
  return (
    <section>
      <p style={{ margin: '0 0 8px', fontWeight: 700 }}>{title}</p>
      {list.length ? <div className="pick">{list.map((t) => <button key={t.id} onClick={() => onPick(t)}>{t.label}</button>)}</div> : <p className="muted">{empty}</p>}
      <button className="btn sm" style={{ marginTop: 10 }} onClick={onCancel}>Batal</button>
    </section>
  );
}

// ------------------------------------------------------------------ split bill dialog
export function SplitModal({ order }: { order: OrderDetail }) {
  const x = usePos();
  const qc = useQueryClient();
  const [pick, setPick] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const moving = Object.values(pick).reduce((a, b) => a + b, 0);
  const left = order.items.reduce((n, it) => n + it.qty, 0) - moving;
  const amount = order.items.reduce((n, it) => n + Math.round((it.total * (pick[it.id] ?? 0)) / it.qty), 0);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ from: OrderDetail; to: OrderDetail }>(`/orders/${order.id}/split`, { items: Object.entries(pick).filter(([, q]) => q > 0).map(([itemId, qty]) => ({ itemId, qty })) });
      toast.success(`${moving} item dipisah ke ${orderNo(r.to.number)}`);
      qc.invalidateQueries({ queryKey: ['table-session'] });
      qc.invalidateQueries({ queryKey: ['floor'] });
      x.setModal(null);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Gagal memisah tagihan');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Pisah tagihan ${orderNo(order.number)}`}
      onClose={() => x.setModal(null)}
      foot={
        <>
          <span className="muted" style={{ marginRight: 'auto', fontSize: 13 }}>Tagihan baru sekitar <b className="num">{rp(amount)}</b>; pajak & service dihitung ulang.</span>
          <button className="btn" onClick={() => x.setModal(null)}>Batal</button>
          <button className="btn pri" disabled={!moving || left < 1 || busy} onClick={submit}>Pisahkan {moving || ''} item</button>
        </>
      }
    >
      <div style={{ padding: '12px 16px' }}>
      <p className="muted" style={{ marginTop: 0 }}>Pilih item yang dibayar terpisah. Item tetap di dapur dengan statusnya sekarang.</p>
      {order.items.map((it) => (
        <div className="splitrow" key={it.id}>
          <span><b>{it.name}</b><small className="muted" style={{ display: 'block' }}>{it.qty} × {rp(it.unitPrice)}</small></span>
          <Stepper value={pick[it.id] ?? 0} min={0} max={it.qty} onChange={(n) => setPick({ ...pick, [it.id]: n })} label={`Jumlah ${it.name} dipisah`} />
        </div>
      ))}
      {left < 1 && moving ? <p className="err">Sisakan minimal satu item di tagihan asal.</p> : null}
      </div>
    </Modal>
  );
}
