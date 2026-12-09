'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ticketAge } from '@tenant-os/domain';
import { Bell, BellOff, Check, ChefHat, Clock, Flame, Lock, RotateCcw, Undo2, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, qs } from '@/lib/api';
import { elapsed, hhmm, useNow, type ItemStatus, type KdsBoard, type KdsTicket } from '@/lib/operations';
import { useLive } from '@/lib/realtime';
import { ORDER_TYPE_LABEL, orderNo } from '@/lib/sales';
import type { DeviceInfo } from '@/components/pos/context';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const STATUS_LABEL: Record<ItemStatus, string> = { pending: 'Antre', preparing: 'Dibuat', ready: 'Siap', cancelled: 'Batal' };
const NEXT: Partial<Record<ItemStatus, ItemStatus>> = { pending: 'preparing', preparing: 'ready', ready: 'preparing' };

/**
 * Kitchen/bar display (75/25): a station's queue of tickets, oldest first, readable at a distance.
 * Tap an item to move it forward (Antre → Dibuat → Siap; tapping a ready item takes it back).
 * Tickets age from neutral to amber (8 min) to rust (15 min). Real-time over Socket.IO with
 * polling as the fallback; the server decides what this screen may bump.
 */
export function Kds({ dev, operator, onLock }: { dev: DeviceInfo; operator: string; onLock: () => void }) {
  const qc = useQueryClient();
  const bound = dev.device.stationId ?? null;
  const [picked, setPicked] = useState<string>(() => (typeof window === 'undefined' ? 'all' : localStorage.getItem(`tos-kds-station:${dev.device.id}`) ?? 'all'));
  const station = bound ?? (picked === 'all' ? null : picked);
  const [sound, setSound] = useState(false);
  const live = useLive(dev.outlet.id, (e) => {
    if (e.topic === 'kds' || e.topic === '*') qc.invalidateQueries({ queryKey: ['kds'] });
  });
  const key = ['kds', station ?? 'all'];
  const board = useQuery({
    queryKey: key,
    queryFn: () => api.get<KdsBoard>(`/kds${qs({ stationId: station })}`),
    refetchInterval: live ? 30_000 : 5_000,
  });
  const now = useNow(1000);

  useEffect(() => {
    if (!bound) localStorage.setItem(`tos-kds-station:${dev.device.id}`, picked);
  }, [picked, bound, dev.device.id]);

  // chime when a ticket this screen has not seen arrives
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = board.data?.active.map((t) => t.orderId) ?? [];
    if (!board.data) return;
    if (seen.current && sound && ids.some((id) => !seen.current!.has(id))) chime();
    seen.current = new Set(ids);
  }, [board.data, sound]);

  const setItem = async (t: KdsTicket, itemId: string, to: ItemStatus) => {
    qc.setQueryData<KdsBoard>(key, (b) => b && { ...b, active: b.active.map((x) => (x.orderId === t.orderId ? { ...x, items: x.items.map((i) => (i.id === itemId ? { ...i, status: to } : i)) } : x)) });
    try {
      await api.post(`/kds/items/${itemId}`, { status: to });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Gagal memperbarui item');
    }
    qc.invalidateQueries({ queryKey: ['kds'] });
  };
  const bump = async (t: KdsTicket, to: 'preparing' | 'ready') => {
    try {
      await api.post(`/kds/orders/${t.orderId}`, { status: to, stationId: station });
      if (to === 'ready') toast(`${orderNo(t.number)} siap`, { action: { label: 'Batalkan', onClick: () => bump(t, 'preparing') } });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Gagal memperbarui pesanan');
    }
    qc.invalidateQueries({ queryKey: ['kds'] });
  };

  const stations = board.data?.stations ?? [];
  const stationName = station ? (stations.find((s) => s.id === station)?.name ?? 'Stasiun') : 'Semua stasiun';
  const active = board.data?.active ?? [];
  const counts = useMemo(() => {
    let late = 0;
    let doing = 0;
    for (const t of active) {
      if (ticketAge(t.sentAt, new Date(now)).level === 'late') late++;
      if (t.items.some((i) => i.status === 'preparing')) doing++;
    }
    return { total: active.length, doing, late };
  }, [active, now]);

  return (
    <div className="pos">
      <div className="K">
        <main className="kboard" aria-label={`Antrean ${stationName}`}>
          <header className="kstrip">
            <ChefHat size={22} {...IC} />
            <h1 className="h">{stationName}</h1>
            <span className="muted">{dev.outlet.name}</span>
            <span className="kclock num">{hhmm(new Date(now))}</span>
            <span className={`klive ${live ? 'on' : ''}`} title={live ? 'Terhubung real-time' : 'Memperbarui tiap 5 detik'}>
              {live ? <Wifi size={16} {...IC} /> : <WifiOff size={16} {...IC} />}
              {live ? 'Live' : 'Polling'}
            </span>
          </header>
          {board.isLoading ? (
            <p className="muted" style={{ padding: 24 }}>Memuat antrean…</p>
          ) : board.error ? (
            <div className="empty"><b>Antrean gagal dimuat</b><span>{board.error.message}</span><button className="btn" onClick={() => board.refetch()}>Coba lagi</button></div>
          ) : !active.length ? (
            <div className="empty kempty">
              <Check size={40} {...IC} />
              <b>Tidak ada pesanan di antrean</b>
              <span>Pesanan baru muncul otomatis begitu kasir mengirimnya.</span>
            </div>
          ) : (
            <div className="ktickets">
              {active.map((t) => (
                <Ticket key={t.orderId} t={t} now={now} showStation={!station} stations={stations} onItem={setItem} onBump={bump} />
              ))}
            </div>
          )}
        </main>
        <aside className="kside" aria-label="Kontrol layar dapur">
          <section>
            <h2 className="kh">Stasiun</h2>
            {bound ? (
              <p className="kbound"><b>{stationName}</b><span className="muted">Perangkat ini terikat ke stasiun ini. Ubah di back-office: Perangkat.</span></p>
            ) : (
              <div className="kstations" role="group" aria-label="Pilih stasiun">
                <button aria-pressed={picked === 'all'} onClick={() => setPicked('all')}>Semua stasiun</button>
                {stations.map((s) => (
                  <button key={s.id} aria-pressed={picked === s.id} onClick={() => setPicked(s.id)}>{s.name}{s.isDefault ? <small>default</small> : null}</button>
                ))}
              </div>
            )}
          </section>
          <section className="kstats" aria-label="Ringkasan antrean">
            <div><span className="num">{counts.total}</span><small>Antre</small></div>
            <div><span className="num">{counts.doing}</span><small>Dibuat</small></div>
            <div className={counts.late ? 'late' : ''}><span className="num">{counts.late}</span><small>Terlambat</small></div>
          </section>
          <section className="krecall">
            <h2 className="kh">Baru selesai</h2>
            {board.data?.recall.length ? (
              <ul>
                {board.data.recall.map((t) => (
                  <li key={t.orderId}>
                    <span><b className="num">{orderNo(t.number)}</b> {t.tableLabel ? `Meja ${t.tableLabel}` : ORDER_TYPE_LABEL[t.type]}</span>
                    <button className="btn sm" onClick={() => bump(t, 'preparing')} aria-label={`Kembalikan ${orderNo(t.number)} ke antrean`}><Undo2 size={16} {...IC} />Kembalikan</button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ fontSize: 13 }}>Pesanan yang ditandai siap muncul di sini, untuk dikembalikan kalau salah tekan.</p>
            )}
          </section>
          <div className="sp" />
          <section className="kfoot">
            <button className="btn" aria-pressed={sound} onClick={() => { setSound(!sound); if (!sound) chime(); }}>
              {sound ? <Bell size={18} {...IC} /> : <BellOff size={18} {...IC} />}{sound ? 'Suara aktif' : 'Suara mati'}
            </button>
            <button className="btn" onClick={() => qc.invalidateQueries({ queryKey: ['kds'] })}><RotateCcw size={18} {...IC} />Muat ulang</button>
            <p className="muted kop">Bertugas: <b>{operator}</b></p>
            <button className="btn dark" onClick={onLock}><Lock size={18} {...IC} />Kunci layar</button>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Ticket({
  t,
  now,
  showStation,
  stations,
  onItem,
  onBump,
}: {
  t: KdsTicket;
  now: number;
  showStation: boolean;
  stations: KdsBoard['stations'];
  onItem: (t: KdsTicket, itemId: string, to: ItemStatus) => void;
  onBump: (t: KdsTicket, to: 'preparing' | 'ready') => void;
}) {
  const age = ticketAge(t.sentAt, new Date(now));
  const pending = t.items.some((i) => i.status === 'pending');
  const where = t.tableLabel ? `Meja ${t.tableLabel}` : ORDER_TYPE_LABEL[t.type];
  const stationName = (id: string | null) => (id ? stations.find((s) => s.id === id)?.name : null);
  return (
    <article className={`tk ${age.level}`} aria-label={`Pesanan ${orderNo(t.number)}, ${where}, ${age.minutes} menit`}>
      <header>
        <span className="no num">{orderNo(t.number)}</span>
        <span className="where">
          <b>{where}</b>
          <small>{[t.tableLabel ? ORDER_TYPE_LABEL[t.type] : null, t.customerName].filter(Boolean).join(' · ') || hhmm(t.sentAt)}</small>
        </span>
        <span className="tm num">
          {age.level === 'late' ? <Flame size={16} {...IC} /> : <Clock size={16} {...IC} />}
          {elapsed(t.sentAt, now)}
        </span>
      </header>
      {t.paymentStatus === 'unpaid' && <p className="tkflag">Belum dibayar</p>}
      {t.note && <p className="tknote">“{t.note}”</p>}
      <ul>
        {t.items.map((i) => {
          const to = NEXT[i.status];
          return (
            <li key={i.id}>
              <button className={`ki ${i.status}`} disabled={!to} onClick={() => to && onItem(t, i.id, to)} aria-label={`${i.qty} ${i.name}, ${STATUS_LABEL[i.status]}${to ? `. Ketuk untuk ${STATUS_LABEL[to].toLowerCase()}` : ''}`}>
                <span className="kq num">{i.qty}×</span>
                <span className="kn">
                  {i.name}
                  {i.modifiers.length ? <small>{i.modifiers.map((m) => m.name).join(' · ')}</small> : null}
                  {i.note ? <em>“{i.note}”</em> : null}
                  {showStation && stationName(i.stationId) ? <small className="kst">{stationName(i.stationId)}</small> : null}
                </span>
                <span className="ks">{i.status === 'ready' ? <Check size={18} {...IC} /> : null}{STATUS_LABEL[i.status]}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <footer>
        {pending && <button className="btn" onClick={() => onBump(t, 'preparing')}>Mulai semua</button>}
        <button className="btn pri" onClick={() => onBump(t, 'ready')}><Check size={18} {...IC} />Siap semua</button>
      </footer>
    </article>
  );
}

let audio: AudioContext | null = null;
function chime() {
  try {
    audio ??= new AudioContext();
    const t0 = audio.currentTime;
    for (const [i, f] of [880, 1320].entries()) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.16 + 0.3);
      o.connect(g).connect(audio.destination);
      o.start(t0 + i * 0.16);
      o.stop(t0 + i * 0.16 + 0.32);
    }
  } catch {
    /* audio blocked until a tap; the toggle itself is that tap */
  }
}
