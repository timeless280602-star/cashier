'use client';
import { useQuery } from '@tanstack/react-query';
import { Bell, Check, Clock, ExternalLink, Gift, Plus, QrCode, Smartphone, Star, Store, XCircle } from 'lucide-react';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { myOrders, type GuestReviewState, type Stage, type TrackView } from '@/lib/guest';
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
        { k: 'paid', label: o.payOnline ? 'Bayar' : 'Bayar di kasir', sub: paid ? 'Lunas' : o.payOnline ? 'Dari HP, atau tunjukkan kode di kasir' : 'Tunjukkan kode di atas' },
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
            <div className="due"><span>{o.due < o.total ? 'Sisa bayar' : o.payOnline ? 'Total bayar' : 'Total bayar di kasir'}</span><b>{rp(o.due)}</b></div>
            {awaiting && o.payOnline && <PayOnline token={token} o={o} onChange={() => q.refetch()} />}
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
          {(o.promotions ?? []).map((p, i) => (
            <div key={i} className="save"><span><PromoName name={p.name} /></span><span className="num">−{rp(p.amount)}</span></div>
          ))}
          {o.service > 0 && <div><span>Service</span><span className="num">{rp(o.service)}</span></div>}
          {o.tax > 0 && <div><span>Pajak</span><span className="num">{rp(o.tax)}</span></div>}
          <div className="tot"><span>Total</span><span className="num">{rp(o.total)}</span></div>
        </div>
      </section>
      {o.member?.joined && !over && (
        <div className="memb" role="status">
          <Gift size={18} {...IC} />
          <span>
            {o.member.pointsEarned ? (
              <><b>+{o.member.pointsEarned} poin</b> masuk ke nomor Anda. Tukar di kasir pada kunjungan berikutnya.</>
            ) : (
              <>Nomor Anda terdaftar untuk poin. <b>Poin masuk setelah pesanan lunas.</b></>
            )}
          </span>
        </div>
      )}
      {o.review && !over && <ReviewCard token={token} items={o.items} review={o.review} onDone={() => q.refetch()} />}
      {point && !over && (
        <p style={{ textAlign: 'center', margin: '18px 0 0' }}><Link className="btn ghost" href={`/o/${point}`}><Plus size={16} {...IC} />Tambah pesanan lain</Link></p>
      )}
      <p className="foot" style={{ paddingBottom: 0 }}>Simpan halaman ini untuk melihat status. Halaman diperbarui otomatis.</p>
    </div>
  );
}

// ------------------------------------------------------------ pay from the phone
function PayOnline({ token, o, onChange }: { token: string; o: TrackView; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [img, setImg] = useState('');
  const p = o.payment && o.payment.status === 'pending' ? o.payment : null;
  useEffect(() => {
    if (p?.display?.kind === 'qr') QRCode.toDataURL(p.display.value, { margin: 1, width: 352 }).then(setImg, () => setImg(''));
    else setImg('');
  }, [p?.display?.kind, p?.display?.value]);
  const start = async (method: 'qris' | 'ewallet') => {
    setBusy(method);
    setErr('');
    try {
      await api.post(`/public/track/${token}/pay`, { method });
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Pembayaran belum bisa dimulai');
    } finally {
      setBusy(null);
    }
  };
  if (p?.display)
    return (
      <div className="payon">
        {p.display.kind === 'redirect' ? (
          <a className="btn pri blk" href={p.display.value} target="_blank" rel="noopener noreferrer"><ExternalLink size={18} {...IC} />Buka aplikasi pembayaran</a>
        ) : p.display.kind === 'va' ? (
          <p>Transfer ke virtual account <b className="num">{p.display.value}</b></p>
        ) : (
          <>
            <span className="lbl">Scan QRIS dengan e-wallet atau m-banking</span>
            {(img || p.display.kind === 'qr_image') && <img className="qris" src={p.display.kind === 'qr_image' ? p.display.value : img} alt="QRIS pembayaran" />}
          </>
        )}
        <small className="muted">Halaman ini berubah otomatis setelah pembayaran diterima{p.expiresAt ? `; QR berlaku sampai ${hhmm(p.expiresAt)}` : ''}.</small>
      </div>
    );
  return (
    <div className="payon">
      <span className="lbl">Bayar dari HP, tanpa antre di kasir</span>
      <div className="payb">
        {o.payOnline!.methods.includes('qris') && (
          <button className="btn pri" disabled={!!busy} onClick={() => start('qris')}><QrCode size={18} {...IC} />{busy === 'qris' ? 'Menyiapkan…' : 'Bayar QRIS'}</button>
        )}
        {o.payOnline!.methods.includes('ewallet') && (
          <button className="btn" disabled={!!busy} onClick={() => start('ewallet')}><Smartphone size={18} {...IC} />{busy === 'ewallet' ? 'Menyiapkan…' : 'E-wallet'}</button>
        )}
      </div>
      {err && <div className="err" role="alert">{err}</div>}
    </div>
  );
}

// ------------------------------------------------------------ reviews
function Rate({ value, onChange, label }: { value: number; onChange?: (n: number) => void; label: string }) {
  return (
    <span className="rstars" role={onChange ? 'radiogroup' : undefined} aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) =>
        onChange ? (
          <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} bintang`} className={n <= value ? 'on' : ''} onClick={() => onChange(n)}>
            <Star size={26} strokeWidth={1.6} fill={n <= value ? 'currentColor' : 'none'} aria-hidden />
          </button>
        ) : (
          <Star key={n} size={16} strokeWidth={1.6} fill={n <= value ? 'currentColor' : 'none'} className={n <= value ? 'on' : ''} aria-hidden />
        ),
      )}
    </span>
  );
}

function ReviewCard({ token, items, review, onDone }: { token: string; items: TrackView['items']; review: GuestReviewState; onDone: () => void }) {
  const [rates, setRates] = useState<Record<number, number>>({});
  const [comments, setComments] = useState<Record<number, string>>({});
  const [overall, setOverall] = useState(0);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const live = items.filter((i) => i.status !== 'cancelled');
  if (review.submitted)
    return (
      <section className="card review" aria-label="Ulasan Anda">
        <h2 className="h">Terima kasih atas ulasannya</h2>
        {review.overall && <p><Rate value={review.overall.rating} label="Nilai kunjungan" /> {review.overall.comment && <span className="muted">“{review.overall.comment}”</span>}</p>}
        <ul className="rlist">
          {review.items.map((r) => (
            <li key={r.position}><span>{items.find((i) => i.position === r.position)?.name}</span><Rate value={r.rating} label="Nilai" /></li>
          ))}
        </ul>
      </section>
    );
  if (!review.open) return review.reason && !review.reason.startsWith('Ulasan dibuka setelah pesanan lunas') ? <p className="foot" style={{ padding: '16px 18px 0' }}>{review.reason}</p> : null;
  const send = async () => {
    const body = {
      overall: overall ? { rating: overall, comment: text.trim() || null } : null,
      items: live.filter((i) => rates[i.position]).map((i) => ({ position: i.position, rating: rates[i.position]!, comment: comments[i.position]?.trim() || null })),
    };
    if (!body.overall && !body.items.length) return setErr('Beri bintang untuk setidaknya satu menu.');
    setBusy(true);
    setErr('');
    try {
      await api.post(`/public/track/${token}/review`, body);
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Ulasan gagal dikirim');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card review" aria-label="Beri ulasan">
      <h2 className="h">Bagaimana pesanan Anda?</h2>
      <p className="muted">Satu kali per pesanan. Bantu kami membuat menu yang lebih enak.</p>
      <ul className="rlist">
        {live.map((i) => (
          <li key={i.position}>
            <span>{i.name}</span>
            <Rate value={rates[i.position] ?? 0} label={`Nilai ${i.name}`} onChange={(n) => setRates((r) => ({ ...r, [i.position]: n }))} />
            {rates[i.position] ? (
              <input className="field" maxLength={300} placeholder={rates[i.position]! <= 2 ? 'Apa yang kurang?' : 'Komentar (opsional)'} value={comments[i.position] ?? ''} onChange={(e) => setComments((c) => ({ ...c, [i.position]: e.target.value }))} />
            ) : null}
          </li>
        ))}
        <li>
          <span><b>Kunjungan secara umum</b></span>
          <Rate value={overall} label="Nilai kunjungan" onChange={setOverall} />
          {overall ? <input className="field" maxLength={500} placeholder="Pelayanan, suasana, waktu tunggu…" value={text} onChange={(e) => setText(e.target.value)} /> : null}
        </li>
      </ul>
      {err && <div className="err" role="alert">{err}</div>}
      <button className="btn pri blk" disabled={busy} onClick={send}>{busy ? 'Mengirim…' : 'Kirim ulasan'}</button>
    </section>
  );
}

/** "Kampanye Instagram Rp10.000 (IG-3HFB6D)": keep the voucher code on one line. */
function PromoName({ name }: { name: string }) {
  const m = /^(.*) \(([^()]+)\)$/.exec(name);
  if (!m) return <>{name}</>;
  return (
    <>
      {m[1]} <span style={{ whiteSpace: 'nowrap' }}>({m[2]})</span>
    </>
  );
}
