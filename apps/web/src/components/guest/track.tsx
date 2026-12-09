'use client';
import { useQuery } from '@tanstack/react-query';
import { Bell, Check, Clock, Plus, Store, XCircle } from 'lucide-react';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { myOrders, type Stage, type TrackView } from '@/lib/guest';
import { orderNo, rp } from '@/lib/sales';

const IC = { strokeWidth: 1.9, 'aria-hidden': true, className: 'ic' } as const;
const ACTIVE: Stage[] = ['awaiting_payment', 'queued', 'preparing', 'ready'];
const ITEM_ST = { pending: 'Antre', preparing: 'Dibuat', ready: 'Siap', cancelled: 'Batal' } as const;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
const initials = (s: string) => s.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

function ping() {
  try {
    navigator.vibrate?.([220, 120, 220]);
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const g = ctx.createGain();
    g.connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.15, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    [659.3, 880, 1174.7].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(g);
      o.start(t + i * 0.14);
      o.stop(t + i * 0.14 + 0.3);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    /* sound and vibration are niceties */
  }
}

export function TrackPage({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ['guest-track', token],
    queryFn: async () => {
      const t0 = Date.now();
      const r = await api.get<TrackView>(`/public/track/${token}`);
      return { ...r, skew: new Date(r.serverTime).getTime() - (t0 + Date.now()) / 2 };
    },
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 3,
    refetchInterval: (query) => (query.state.data && !ACTIVE.includes(query.state.data.stage) ? false : 5000),
    refetchOnWindowFocus: true,
  });
  const o = q.data;
  const [qr, setQr] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const prev = useRef<Stage | null>(null);
  const [point, setPoint] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    setPoint(myOrders().find((m) => m.track === token)?.point ?? null);
  }, [token]);
  useEffect(() => {
    if (!o?.code) return;
    QRCode.toDataURL(o.code, { margin: 1, width: 352, errorCorrectionLevel: 'M', color: { dark: '#202622', light: '#ffffff' } }).then(setQr, () => setQr(''));
  }, [o?.code]);
  // "Siap" is the moment the guest waits for: buzz, chime, and say it in the tab title
  useEffect(() => {
    if (!o) return;
    if (o.stage === 'ready' && prev.current && prev.current !== 'ready') ping();
    prev.current = o.stage;
    document.title = o.stage === 'ready' ? `Siap diambil · ${o.code}` : `${o.code} · ${o.business.name}`;
  }, [o]);

  if (q.isLoading) return <div className="wrap center" aria-busy="true"><span className="muted">Memuat status pesanan…</span></div>;
  if (!o) {
    const nf = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="wrap center">
        <div style={{ display: 'grid', gap: 10, justifyItems: 'center' }}>
          <Store size={40} {...IC} style={{ color: 'var(--muted)' }} />
          <h1 className="h" style={{ margin: 0, fontSize: 20 }}>{nf ? 'Pesanan tidak ditemukan' : 'Status belum bisa dimuat'}</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 320 }}>{nf ? 'Tautan ini tidak berlaku. Tanyakan ke kasir dengan menyebut nama Anda.' : 'Periksa koneksi internet. Halaman akan mencoba lagi.'}</p>
          {!nf && <button className="btn" onClick={() => q.refetch()}>Coba lagi</button>}
        </div>
      </div>
    );
  }

  const t = now + (q.data?.skew ?? 0);
  const left = o.expiresAt ? Math.max(0, new Date(o.expiresAt).getTime() - t) : null;
  const awaiting = o.stage === 'awaiting_payment';
  const over = o.stage === 'expired' || o.stage === 'cancelled';
  const paid = o.paymentStatus === 'paid';
  const steps = (o.kitchenAfterPaid
    ? [
        { k: 'placed', label: 'Pesanan terkirim', sub: `${hhmm(o.createdAt)} · ${o.customerName ?? ''}` },
        { k: 'paid', label: 'Bayar di kasir', sub: paid ? 'Lunas' : 'Tunjukkan kode di atas' },
        { k: 'cook', label: 'Sedang dibuat', sub: 'Dapur dan bar menyiapkan pesanan' },
        { k: 'ready', label: o.tableLabel && o.type === 'dine_in' ? `Siap, diantar ke Meja ${o.tableLabel}` : 'Siap diambil', sub: 'Kami panggil nama Anda' },
      ]
    : [
        { k: 'placed', label: 'Pesanan terkirim', sub: `${hhmm(o.createdAt)} · ${o.customerName ?? ''}` },
        { k: 'cook', label: 'Sedang dibuat', sub: 'Langsung masuk dapur' },
        { k: 'ready', label: o.tableLabel && o.type === 'dine_in' ? `Siap, diantar ke Meja ${o.tableLabel}` : 'Siap diambil', sub: paid ? 'Lunas' : 'Bayar di kasir setelah selesai' },
      ]) as { k: string; label: string; sub: string }[];
  const reached = (k: string) => {
    if (k === 'placed') return true;
    if (k === 'paid') return paid || ['queued', 'preparing', 'ready', 'completed'].includes(o.stage);
    if (k === 'cook') return ['preparing', 'ready', 'completed'].includes(o.stage);
    if (k === 'ready') return ['ready', 'completed'].includes(o.stage);
    return false;
  };
  const current = over ? -1 : steps.findIndex((s) => !reached(s.k));

  return (
    <div className="wrap" style={{ paddingBottom: 40 }}>
      <header className="mast">
        <div className="row1">
          <span className="mono" style={{ background: o.business.brandColor }} aria-hidden>{initials(o.business.name)}</span>
          <h1>{o.business.name}</h1>
        </div>
        <div className="row2">
          <span>{o.outlet.name}</span>
          {o.tableLabel ? <span className="chip">Meja {o.tableLabel}</span> : <span className="chip">{o.type === 'takeaway' ? 'Bawa pulang' : 'Makan di sini'}</span>}
          {!over && o.stage !== 'completed' && <span className="live" style={{ marginLeft: 'auto' }}><i />{q.isFetching ? 'Memperbarui' : 'Langsung'}</span>}
        </div>
      </header>

      {o.stage === 'ready' && (
        <div className="ready" role="status" aria-live="assertive">
          <Bell size={28} {...IC} />
          <span className="big">Pesanan Anda siap!</span>
          <span>{o.tableLabel && o.type === 'dine_in' ? `Kami antar ke Meja ${o.tableLabel}.` : 'Silakan ambil di konter dan sebutkan kode ini.'}</span>
          <span className="code num">{o.code}</span>
        </div>
      )}

      {over ? (
        <div className="gone" role="status">
          <XCircle size={34} {...IC} style={{ color: 'var(--danger-text)' }} />
          <b className="h" style={{ fontSize: 18 }}>{o.stage === 'expired' ? 'Pesanan kedaluwarsa' : 'Pesanan dibatalkan'}</b>
          <span className="muted" style={{ maxWidth: 320 }}>
            {o.stage === 'expired' ? 'Pesanan ini belum dibayar sampai batas waktu, jadi dibatalkan otomatis. Tidak ada yang ditagihkan.' : 'Pesanan ini dibatalkan oleh outlet. Tanyakan ke kasir bila ada pertanyaan.'}
          </span>
          {point && <Link className="btn pri" href={`/o/${point}`}><Plus size={18} {...IC} />Pesan lagi</Link>}
        </div>
      ) : (
        (awaiting || o.due > 0) && (
          <section className="ticket" aria-label="Kode pesanan untuk kasir">
            <div className="top">
              <span className="lbl">{awaiting ? 'Tunjukkan ke kasir' : 'Kode pesanan'}</span>
              <span className="code" aria-label={`Kode ${o.code.split('').join(' ')}`}>{o.code}</span>
              {qr && <span className="qr"><img src={qr} alt={`QR kode pesanan ${o.code}`} /></span>}
              <span className="muted" style={{ fontSize: 13 }}>Pesanan {orderNo(o.number)} · atas nama {o.customerName}</span>
            </div>
            <div className="perf" aria-hidden />
            <div className="due"><span>{o.due < o.total ? 'Sisa bayar' : 'Total bayar di kasir'}</span><b>{rp(o.due)}</b></div>
            {left !== null && awaiting && (
              <div className={`clock${left < 3 * 60_000 ? ' hot' : ''}`} role="timer" aria-live="off">
                <span><Clock size={14} {...IC} /> Bayar sebelum {hhmm(o.expiresAt!)}</span>
                <b>{Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}</b>
              </div>
            )}
          </section>
        )
      )}

      {!over && (
        <ol className="steps" aria-label="Status pesanan">
          {steps.map((s, i) => {
            const done = reached(s.k);
            const cls = done ? 'done' : i === current ? 'now' : '';
            return (
              <li key={s.k} className={cls} aria-current={i === current ? 'step' : undefined}>
                <span className="dot">{done && <Check size={14} strokeWidth={3} aria-hidden />}</span>
                <span><b>{s.label}</b><small>{s.sub}</small></span>
                <span />
              </li>
            );
          })}
          {o.stage === 'completed' && (
            <li className="done"><span className="dot"><Check size={14} strokeWidth={3} aria-hidden /></span><span><b>Selesai</b><small>Terima kasih sudah memesan</small></span><span /></li>
          )}
        </ol>
      )}

      <section className="card" aria-label="Rincian pesanan">
        <ul className="lines">
          {o.items.map((i, n) => (
            <li className="line" key={n}>
              <span>
                <span className="ln">{i.qty}× {i.name}</span>
                {i.modifiers.length > 0 && <span className="lm" style={{ display: 'block' }}>{i.modifiers.join(' · ')}</span>}
                {i.note && <span className="lm" style={{ display: 'block' }}>“{i.note}”</span>}
              </span>
              {!over && (o.stage !== 'awaiting_payment') ? <span className={`st ${i.status}`}>{ITEM_ST[i.status]}</span> : <span />}
            </li>
          ))}
        </ul>
        <div className="ledger" style={{ borderTop: '1px solid var(--line)' }}>
          <div><span>Subtotal</span><span className="num">{rp(o.subtotal)}</span></div>
          {o.service > 0 && <div><span>Service</span><span className="num">{rp(o.service)}</span></div>}
          {o.tax > 0 && <div><span>Pajak</span><span className="num">{rp(o.tax)}</span></div>}
          <div className="tot"><span>Total</span><span className="num">{rp(o.total)}</span></div>
        </div>
      </section>
      {point && !over && (
        <p style={{ textAlign: 'center', margin: '18px 0 0' }}><Link className="btn ghost" href={`/o/${point}`}><Plus size={16} {...IC} />Tambah pesanan lain</Link></p>
      )}
      <p className="foot" style={{ paddingBottom: 0 }}>Simpan halaman ini untuk melihat status. Halaman diperbarui otomatis.</p>
    </div>
  );
}
