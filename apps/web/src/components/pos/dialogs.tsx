'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { problemMessage, quickTenders, resolveSelection, type Discount } from '@tenant-os/domain';
import { AlertTriangle, ArrowLeft, Banknote, Check, CloudOff, CreditCard, Delete, Info, Lock, Minus, Play, Plus, Printer, QrCode, Search, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { api, ApiError, isNetworkError, qs, reach, type Page } from '@/lib/api';
import { enqueue, offlineSale } from '@/lib/offline/outbox';
import {
  FULFILLMENT_LABEL,
  METHOD_LABEL,
  newKey,
  NEXT_STEP,
  ORDER_TYPE_LABEL,
  orderNo,
  PAYMENT_LABEL,
  pctLabel,
  rp,
  type OrderDetail,
  type OrderListItem,
  type PaymentRow,
} from '@/lib/sales';
import { discountLabel, offlineIssue, priceCart } from './cart';
import { SyncModal } from './sync';
import { DrawerModal, HardwareModal } from './hardware';
import { hwSettings, kickDrawer, kitchenLines, printLines, receiptLines } from '@/lib/printer';
import { usePos, type Approver } from './context';
import { Art } from './workstation';
import { SplitModal } from './floor';
import { SelfOrderModal } from './selforder';
import { MemberModal } from './members';
import { useNow } from '@/lib/operations';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Terjadi kesalahan');

export function Dialogs() {
  const x = usePos();
  return (
    <>
      <ModalSwitch />
      {x.approval && <ApproveModal />}
    </>
  );
}

function ModalSwitch() {
  const x = usePos();
  const m = x.modal;
  if (!m) return null;
  switch (m.k) {
    case 'mods':
      return <ModSheet productId={m.productId} edit={m.edit} />;
    case 'pay':
      return <PayModal target={m.target} />;
    case 'receipt':
      return <ReceiptModal order={m.order} change={m.change} />;
    case 'held':
      return <HeldModal />;
    case 'orders':
      return <OrdersModal />;
    case 'stock':
      return <StockModal />;
    case 'split':
      return <SplitModal order={m.order} />;
    case 'selforders':
      return <SelfOrderModal code={m.code} />;
    case 'member':
      return <MemberModal />;
    case 'drawer':
      return <DrawerModal />;
    case 'hardware':
      return <HardwareModal />;
    case 'sync':
      return <SyncModal />;
  }
}

export function Modal({ title, onClose, children, foot, wide }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // the same Modal instance can switch content (loading → loaded): Escape must call the current onClose
  const close = useRef(onClose);
  close.current = onClose;
  // layout effect: Escape works from the first painted frame (fast cashiers, and tests, press it right away)
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[data-af]') ?? ref.current?.querySelector<HTMLElement>('button');
    el?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="ov" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dlg" role="dialog" aria-modal="true" aria-label={title} ref={ref} style={wide ? { width: 'min(900px,100%)' } : undefined}>
        <header><h2 className="h">{title}</h2><button className="iconbtn" aria-label="Tutup" onClick={onClose}><X size={18} {...IC} /></button></header>
        <div className="body">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ modifiers
function ModSheet({ productId, edit }: { productId: string; edit?: import('./cart').CartLine }) {
  const x = usePos();
  const p = x.menu.products.find((q) => q.id === productId)!;
  const defaults = () => p.groups.flatMap((g) => g.options.filter((o) => o.isDefault && o.isAvailable !== false).slice(0, g.maxSelect).map((o) => o.id));
  const [pick, setPick] = useState<string[]>(edit ? edit.optionIds : defaults());
  const [q, setQ] = useState(1);
  const sel = resolveSelection(p.price, p.groups, pick);
  const missing = sel.problems.filter((pr) => pr.code === 'TOO_FEW');
  const other = sel.problems.filter((pr) => pr.code !== 'TOO_FEW');
  const tog = (gid: string, oid: string) => {
    const g = p.groups.find((y) => y.id === gid)!;
    const inG = pick.filter((id) => g.options.some((o) => o.id === id));
    if (g.maxSelect === 1) return setPick([...pick.filter((id) => !inG.includes(id)), oid]);
    if (pick.includes(oid)) return setPick(pick.filter((id) => id !== oid));
    if (inG.length >= g.maxSelect) return toast(`${g.name}: maksimal ${g.maxSelect} pilihan`);
    setPick([...pick, oid]);
  };
  return (
    <Modal
      title={edit ? 'Ubah varian' : 'Pilih varian'}
      onClose={() => x.setModal(null)}
      foot={
        <>
          {!edit && (
            <div className="qty" role="group" aria-label="Jumlah">
              <button aria-label="Kurangi" disabled={q <= 1} onClick={() => setQ(q - 1)}><Minus size={18} {...IC} /></button>
              <output className="num">{q}</output>
              <button aria-label="Tambah" disabled={q >= 999} onClick={() => setQ(q + 1)}><Plus size={18} {...IC} /></button>
            </div>
          )}
          <span style={{ flex: 1 }} className={missing.length || other.length ? 'err' : 'muted'}>
            {missing.length || other.length ? <><AlertTriangle size={14} {...IC} />{[...missing, ...other].map(problemMessage).join(' · ')}</> : 'Semua pilihan wajib terisi'}
          </span>
          <button className="btn pri" style={{ minWidth: 220 }} disabled={sel.problems.length > 0} onClick={() => x.commitMods(p, pick, q, edit)}>
            {edit ? 'Simpan' : 'Tambahkan'} · <span className="num">{rp(sel.unitPrice * (edit ? 1 : q))}</span>
          </button>
        </>
      }
    >
      <div className="mod">
        <div className="mph">
          <Art p={p} size="big" />
          <div>
            <b className="h" style={{ fontSize: 18 }}>{p.name}</b>
            <span className="muted num">{p.sku} · harga dasar {rp(p.price)}</span>
            {p.description && <span className="muted" style={{ fontSize: 13 }}>{p.description}</span>}
          </div>
        </div>
        <div>
          {p.groups.map((g, gi) => (
            <div className="grp" key={g.id}>
              <h3>
                {g.name}
                <em className={g.minSelect ? 'req' : ''}>
                  {g.minSelect ? `Wajib · pilih ${g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`}` : g.maxSelect > 1 ? `Opsional · maks. ${g.maxSelect}` : 'Opsional'}
                </em>
              </h3>
              <div className="opts" role="group" aria-label={g.name}>
                {g.options.map((o, i) => (
                  <button key={o.id} className="opt" data-af={gi === 0 && i === 0 ? '' : undefined} aria-pressed={pick.includes(o.id)} disabled={o.isAvailable === false} onClick={() => tog(g.id, o.id)}>
                    <span>{o.name}{o.isAvailable === false ? ' (habis)' : ''}</span>
                    <small className="num">{o.priceDelta ? `+${rp(o.priceDelta)}` : '—'}</small>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ discount editor
export function DiscountEditor({ cur, max, onApply, onClear, label }: { cur: Discount | null; max: number; onApply: (d: Discount) => void; onClear: () => void; label: string }) {
  const [t, setT] = useState<Discount['type']>(cur?.type ?? 'percent');
  const [v, setV] = useState(cur ? String(cur.value) : '');
  const [err, setErr] = useState('');
  const apply = (tt: Discount['type'], vv: string) => {
    const n = parseInt(vv.replace(/\D/g, ''), 10);
    if (!n || n <= 0) return setErr('Isi nilai diskon lebih dari 0.');
    if (tt === 'percent' && n > 100) return setErr('Diskon persen maksimal 100%.');
    if (tt === 'amount' && n > max) return setErr(`Diskon melebihi ${rp(max)}. Total tidak boleh negatif.`);
    setErr('');
    onApply({ type: tt, value: n });
  };
  const pre = t === 'percent' ? [5, 10, 15, 20] : [5000, 10000, 20000];
  return (
    <form className="disc" onSubmit={(e) => { e.preventDefault(); apply(t, v); }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, fontSize: 13 }}><span>{label}</span><small>Dasar {rp(max)}</small></div>
      <div className="dr">
        <div className="seg">
          <button type="button" aria-pressed={t === 'percent'} onClick={() => { setT('percent'); setErr(''); }}>%</button>
          <button type="button" aria-pressed={t === 'amount'} onClick={() => { setT('amount'); setErr(''); }}>Rp</button>
        </div>
        <input className="field" inputMode="numeric" aria-label={`${label} nilai`} placeholder={t === 'percent' ? 'mis. 10' : 'mis. 5000'} value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} />
        <button className="btn dark" type="submit">Terapkan</button>
      </div>
      <div className="pre">
        {pre.map((n) => <button type="button" key={n} onClick={() => { setV(String(n)); apply(t, String(n)); }}>{t === 'percent' ? `${n}%` : rp(n)}</button>)}
        {cur && <button type="button" style={{ color: 'var(--bad)' }} onClick={onClear}>Hapus diskon</button>}
      </div>
      {err && <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{err}</div>}
      <small>Diskon manual butuh izin. Tanpa izin, manager menyetujui dengan PIN saat pembayaran.</small>
    </form>
  );
}

// ------------------------------------------------------------ payment
function PayModal({ target }: { target: 'cart' | OrderDetail }) {
  const x = usePos();
  const qc = useQueryClient();
  const cartPriced = target === 'cart' ? x.priced : null;
  const due = target === 'cart' ? (cartPriced?.ok ? cartPriced.r.total : 0) : target.due;
  const total = target === 'cart' ? due : target.total;
  const label = target === 'cart' ? 'pesanan baru' : orderNo(target.number);
  const [t, setT] = useState('');
  const [meth, setMeth] = useState<'cash' | 'qris'>('cash');
  const offline = !x.online;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ order: OrderDetail; payment: PaymentRow } | null>(null);
  const keyRef = useRef(newKey()); // one idempotency key per attempt; reused when the request is retried
  const tv = parseInt(t || '0', 10);
  const ch = tv - due;
  const gw = x.menu.payments.gateway;
  const key = (k: string) => setT((v) => (k === 'del' ? v.slice(0, -1) : (v + k).replace(/^0+/, '').slice(0, 9)));

  const orderFor = async () => (target === 'cart' ? x.submitCart() : target);
  const done = (order: OrderDetail, change: number | null) => {
    if (target === 'cart') x.finishCart();
    qc.invalidateQueries({ queryKey: ['pos-orders'] });
    qc.invalidateQueries({ queryKey: ['pos-orders-open'] });
    x.setModal({ k: 'receipt', order, change });
  };

  /**
   * Phase 8: cash taken without the server. The sale is written to the device (durably) before the receipt shows;
   * the same cart id and payment key go with it, so if the server did receive the online attempt nothing is doubled.
   */
  const payOffline = async (dropped: boolean) => {
    if (target !== 'cart' || !cartPriced?.ok) throw new Error('Pesanan tersimpan hanya bisa dibayar saat online.');
    const issue = offlineIssue(x.cart, x.menu, x.operator.permissions);
    if (issue) throw new Error(dropped ? `Koneksi terputus. ${issue}` : issue);
    const sale = offlineSale({
      cart: x.cart,
      priced: cartPriced.r,
      menu: x.menu,
      operator: { membershipId: x.operator.membershipId, name: x.operator.name },
      tendered: tv,
      paymentKey: keyRef.current,
    });
    const entry = await enqueue(sale.build);
    keyRef.current = newKey();
    x.finishCart();
    x.setModal({ k: 'receipt', order: entry.receipt, change: (entry.receipt.payments[0]?.change ?? 0) });
    if (dropped) toast.warning('Koneksi terputus saat membayar. Transaksi disimpan di perangkat dan dikirim otomatis saat online.');
  };

  const payCash = async (partial: boolean) => {
    setBusy(true);
    setError('');
    if (offline && !partial) {
      try {
        await payOffline(false);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const order = await orderFor();
      const res = await reach(`/api/v1/orders/${order.id}/payments`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': keyRef.current },
        body: JSON.stringify({ method: 'cash', amount: tv }),
      });
      const body = await res.json();
      if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Pembayaran gagal');
      keyRef.current = newKey();
      if (partial && body.order.due > 0) {
        toast.success(`Diterima ${rp(body.payment.amount)}. Sisa ${rp(body.order.due)}.`);
        qc.invalidateQueries({ queryKey: ['pos-orders'] });
        if (target === 'cart') x.finishCart();
        x.setModal({ k: 'pay', target: body.order });
        return;
      }
      done(body.order, body.payment.change);
    } catch (e) {
      if (e instanceof Error && e.message === 'Persetujuan dibatalkan') setError('Diskon belum disetujui. Hapus diskon atau minta persetujuan manager.');
      else if (isNetworkError(e) && target === 'cart' && !partial) {
        // the line dropped in the middle of the payment: the till takes over offline (same cart id, same key)
        try {
          await payOffline(true);
        } catch (e2) {
          setError(errMsg(e2));
        }
      } else if (isNetworkError(e)) setError('Koneksi terputus. Pembayaran sebagian dan pesanan tersimpan menunggu koneksi kembali.');
      else setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const startQris = async () => {
    setBusy(true);
    setError('');
    try {
      const order = await orderFor();
      const res = await fetch(`/api/v1/orders/${order.id}/payments`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': keyRef.current },
        body: JSON.stringify({ method: 'qris' }),
      });
      const body = await res.json();
      if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Gagal membuat QRIS');
      keyRef.current = newKey();
      setPending({ order: body.order, payment: body.payment });
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={`Pembayaran ${label}`}
      onClose={() => !busy && x.setModal(null)}
      foot={
        pending ? null : (
          <>
            <button className="btn" onClick={() => x.setModal(null)} disabled={busy}><ArrowLeft size={16} {...IC} />Kembali ke pesanan</button>
            <span style={{ flex: 1 }} />
            {meth === 'cash' && t && ch < 0 && !offline && (
              <button className="btn" disabled={busy} onClick={() => payCash(true)}>Terima sebagian {rp(tv)}</button>
            )}
            {meth === 'cash' || offline ? (
              <button className="btn pri" style={{ minWidth: 240, minHeight: 52, fontSize: 16 }} data-testid="confirm-pay" disabled={busy || !t || ch < 0} onClick={() => payCash(false)}>
                {offline ? <CloudOff size={18} {...IC} /> : <Banknote size={18} {...IC} />}{busy ? 'Memproses…' : `Terima tunai ${t && ch >= 0 ? rp(tv) : ''}${offline ? ' (offline)' : ''}`}
              </button>
            ) : (
              <button className="btn pri" style={{ minWidth: 240, minHeight: 52, fontSize: 16 }} disabled={busy || !gw} onClick={startQris}>
                <QrCode size={18} {...IC} />Tampilkan QRIS
              </button>
            )}
          </>
        )
      }
    >
      {pending ? (
        <QrisWait pending={pending} onPaid={(o) => done(o, null)} onCancel={() => setPending(null)} />
      ) : (
        <div className="pay">
          <div className="due">
            <div>
              <span className="muted">Jumlah tagihan{target !== 'cart' && target.paidTotal ? ` · sudah dibayar ${rp(target.paidTotal)} dari ${rp(total)}` : ''}</span>
              <div className="bigfig num" aria-live="polite" data-testid="amount-due">{rp(due)}</div>
            </div>
            <div className="meth" role="group" aria-label="Metode bayar">
              <button aria-pressed={meth === 'cash' || offline} onClick={() => setMeth('cash')}><Banknote size={18} {...IC} />Tunai<small>{offline ? 'Disimpan offline' : 'Hitung kembalian'}</small></button>
              <button aria-pressed={meth === 'qris' && !offline} disabled={offline} onClick={() => setMeth('qris')}><QrCode size={18} {...IC} />QRIS<small>{offline ? 'Butuh koneksi' : gw ? (gw.sandbox ? 'Sandbox lokal' : 'Gateway') : 'Belum terhubung'}</small></button>
              <button disabled aria-disabled="true" style={{ opacity: 0.6 }}><CreditCard size={18} {...IC} />Kartu / EDC<small>Belum terhubung</small></button>
            </div>
            {offline && (
              <div className="notice" role="status">
                <CloudOff size={18} {...IC} />
                <span>Offline: tunai dicatat di perangkat dengan nomor struk offline, lalu dikirim ke server otomatis saat online. Pembayaran sebagian menunggu koneksi.</span>
              </div>
            )}
            {meth === 'cash' || offline ? (
              <>
                <div className="tender"><span className="muted">Uang diterima</span><strong className="num" data-testid="tender">{t ? rp(tv) : 'Rp0'}</strong></div>
                <div className="quick" role="group" aria-label="Nominal cepat">
                  {quickTenders(due).map((v) => (
                    <button key={v} aria-pressed={tv === v} onClick={() => setT(String(v))}><span className="num">{v === due ? 'Uang pas' : rp(v)}</span></button>
                  ))}
                </div>
                <div className={`change${t && ch < 0 ? ' short' : ''}`} role="status">
                  <span>{!t ? 'Kembalian' : ch < 0 ? 'Uang kurang' : 'Kembalian'}</span>
                  <strong className="num" data-testid="change">{t ? rp(Math.abs(ch)) : '—'}</strong>
                </div>
              </>
            ) : (
              <div className="notice">
                <Info size={18} {...IC} />
                <span>
                  {gw
                    ? 'QRIS berstatus Lunas hanya setelah gateway mengirim konfirmasi bertanda tangan. Tidak ada tombol “tandai lunas”.'
                    : 'Payment gateway belum dipilih, jadi QRIS belum bisa dipakai. Saat ini hanya tunai.'}
                </span>
              </div>
            )}
            {error && <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{error}</div>}
          </div>
          {meth === 'cash' || offline ? (
            <div className="keys" role="group" aria-label="Keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0', 'del'].map((k) => (
                <button key={k} aria-label={k === 'del' ? 'Hapus angka' : k} onClick={() => key(k)}>{k === 'del' ? <Delete size={22} {...IC} style={{ margin: 'auto' }} /> : k}</button>
              ))}
            </div>
          ) : (
            <div className="empty"><QrCode size={48} {...IC} /><span>{gw ? 'QR muncul setelah Anda menekan Tampilkan QRIS' : 'Menunggu pilihan payment gateway'}</span></div>
          )}
        </div>
      )}
    </Modal>
  );
}

function QrisWait({ pending, onPaid, onCancel }: { pending: { order: OrderDetail; payment: PaymentRow }; onPaid: (o: OrderDetail) => void; onCancel: () => void }) {
  const [img, setImg] = useState('');
  const [status, setStatus] = useState(pending.payment.status);
  useEffect(() => {
    const d = pending.payment.display;
    if (!d?.value) return;
    // Midtrans hands out a QR image URL; other providers give the QRIS string we render locally
    if (d.kind === 'qr_image') setImg(d.value);
    else QRCode.toDataURL(d.value, { margin: 1, width: 260 }).then(setImg);
  }, [pending.payment.display]);
  useEffect(() => {
    if (status !== 'pending') return;
    const t = setInterval(async () => {
      try {
        const p = await api.get<PaymentRow>(`/payments/${pending.payment.id}`);
        setStatus(p.status);
        if (p.status === 'succeeded') onPaid(await api.get<OrderDetail>(`/orders/${pending.order.id}`));
      } catch {
        /* keep polling */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [status, pending, onPaid]);
  const cancel = async () => {
    await api.post(`/payments/${pending.payment.id}/cancel`);
    onCancel();
  };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr)', gap: 20, padding: 20, alignItems: 'center' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {img ? <img src={img} alt="Kode QRIS" width={260} height={260} style={{ borderRadius: 6, border: '1px solid var(--line)' }} /> : <div style={{ width: 260, height: 260 }} className="photo" />}
      <div style={{ display: 'grid', gap: 12 }}>
        <div className="bigfig num">{rp(pending.payment.amount)}</div>
        <span className={`badge ${status === 'pending' ? 'b-warn' : status === 'succeeded' ? 'b-ok' : 'b-bad'}`}><i />{status === 'pending' ? 'Menunggu konfirmasi gateway' : status === 'succeeded' ? 'Lunas' : 'Gagal / kedaluwarsa'}</span>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>Minta pelanggan memindai kode. Status berubah otomatis setelah gateway mengonfirmasi. Berlaku sampai {pending.payment.expiresAt ? new Date(pending.payment.expiresAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '—'}.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={cancel}><X size={16} {...IC} />Batalkan QR, pakai cara lain</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ receipt + print
function ReceiptModal({ order, change }: { order: OrderDetail; change: number | null }) {
  const x = usePos();
  const qc = useQueryClient();
  const stations = useStationNames(x.dev.outlet.id);
  const [print, setPrint] = useState<'receipt' | 'kitchen' | null>(null);
  useEffect(() => {
    if (!print) return;
    const t = setTimeout(() => {
      window.print();
      setPrint(null);
    }, 50);
    return () => clearTimeout(t);
  }, [print]);
  /** a thermal printer prints straight away; the browser path opens the print dialog with the CSS slip */
  const slip = async (kind: 'receipt' | 'kitchen', kick = false) => {
    try {
      const st = kind === 'kitchen' && !stations.size ? await qc.fetchQuery(stationsQuery(x.dev.outlet.id)).then((l) => new Map(l.map((s) => [s.id, s.name]))).catch(() => stations) : stations;
      const lines = kind === 'receipt' ? receiptLines(order, { tenant: x.dev.tenant.name, cashier: x.operator.name }) : kitchenLines(order, st);
      if (!(await printLines(lines, { kick }))) setPrint(kind);
    } catch (e) {
      toast.error(`Printer: ${errMsg(e)}`);
    }
  };
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current) return;
    auto.current = true;
    const hw = hwSettings();
    const kick = hw.kickOnCash && change !== null;
    void (async () => {
      if (hw.autoReceipt) await slip('receipt', kick);
      else if (kick) await kickDrawer().catch(() => undefined);
      if (hw.autoKitchen && hw.transport !== 'browser') await slip('kitchen');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pl, pt] = PAYMENT_LABEL[order.paymentStatus];
  const [fl, ft] = FULFILLMENT_LABEL[order.fulfillmentStatus];
  const tone = (t: string) => (t === 'success' ? 'b-ok' : t === 'warning' ? 'b-warn' : t === 'danger' ? 'b-bad' : t === 'info' ? 'b-info' : 'b-neu');
  const lastCash = [...order.payments].reverse().find((p) => p.method === 'cash' && p.status === 'succeeded');
  const pendingOffline = order.offline?.pending ? order.offline : null;
  return (
    <Modal
      title={pendingOffline ? `Struk offline · ${pendingOffline.ref}` : `Pembayaran tercatat · ${orderNo(order.number)}`}
      onClose={() => x.setModal(null)}
      foot={
        <>
          <button className="btn" onClick={() => void slip('receipt')} data-testid="print-receipt"><Printer size={16} {...IC} />Cetak struk</button>
          <button className="btn" onClick={() => void slip('kitchen')}><Printer size={16} {...IC} />Tiket dapur</button>
          <span style={{ flex: 1 }} />
          <button className="btn pri" data-af onClick={() => x.setModal(null)}>Pesanan baru</button>
        </>
      }
    >
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        {change !== null && (
          <div className="change" style={{ padding: '14px 16px' }}><span>Kembalian</span><strong className="num" style={{ fontSize: 34 }} data-testid="receipt-change">{rp(change)}</strong></div>
        )}
        <div className="ledger" style={{ fontSize: 14 }}>
          <div><span className="lk">Total</span><span className="num">{rp(order.total)}</span></div>
          {lastCash && <div><span className="lk">Tunai diterima</span><span className="num">{rp(lastCash.tendered ?? lastCash.amount)}</span></div>}
          {pendingOffline ? (
            <div><span className="lk">Nomor struk offline</span><span className="num" data-testid="offline-ref" style={{ fontFamily: 'var(--font-display)', fontWeight: 700, letterSpacing: '.08em' }}>{pendingOffline.ref}</span></div>
          ) : (
            <div><span className="lk">Kode pesanan</span><span className="num" style={{ fontFamily: 'var(--font-display)', fontWeight: 700, letterSpacing: '.08em' }}>{order.code}</span></div>
          )}
          {order.promoDiscount ? <div className="neg"><span>Hemat promo, voucher & poin</span><span className="num">−{rp(order.promoDiscount)}</span></div> : null}
        </div>
        {order.customer && (
          <div className="mbr-card" aria-label={`Member ${order.customer.name}`}>
            <span className="mbr-av" style={order.customer.tierColor ? { background: order.customer.tierColor } : undefined} aria-hidden>{order.customer.name.slice(0, 1).toUpperCase()}</span>
            <span className="mbr-who"><b>{order.customer.name}</b><small>{order.customer.tier ? `${order.customer.tier} · ` : ''}{order.paymentStatus === 'paid' ? 'poin pesanan ini sudah masuk' : 'poin masuk setelah lunas'}</small></span>
            <span className="mbr-pts"><b className="num">{order.customer.points}</b><small>saldo poin</small></span>
          </div>
        )}
        <div className="stat">
          <div><small>Status pembayaran</small><span className={`badge ${tone(pt)}`}><i />{pl}</span><small>{order.payments.filter((p) => p.status === 'succeeded').map((p) => METHOD_LABEL[p.method]).join(' + ')}</small></div>
          {pendingOffline ? (
            <div><small>Status pesanan</small><span className="badge b-sq b-warn"><i />Tersimpan di perangkat</span><small>{ORDER_TYPE_LABEL[order.type]}{order.tableLabel ? ` · Meja ${order.tableLabel}` : ''} · dikirim ke server saat online</small></div>
          ) : (
            <div><small>Status pesanan</small><span className={`badge b-sq ${tone(ft)}`}><i />{fl}</span><small>{ORDER_TYPE_LABEL[order.type]}{order.tableLabel ? ` · Meja ${order.tableLabel}` : ''}{order.sentToKitchenAt ? ' · masuk antrean dapur' : ''}</small></div>
          )}
        </div>
      </div>
      {print && createPortal(<PrintSlip order={order} kind={print} tenant={x.dev.tenant.name} cashier={x.operator.name} stations={stations} />, document.body)}
    </Modal>
  );
}

/** Station names for kitchen tickets (one ticket per station). */
const stationsQuery = (outletId: string) => ({
  queryKey: ['pos-stations', outletId],
  queryFn: () => api.get<{ id: string; name: string; status: string }[]>(`/stations?outletId=${outletId}`),
  staleTime: 5 * 60_000,
});
function useStationNames(outletId: string) {
  const q = useQuery(stationsQuery(outletId));
  return new Map((q.data ?? []).map((s) => [s.id, s.name]));
}

export function PrintSlip({ order, kind, tenant, cashier, stations }: { order: OrderDetail; kind: 'receipt' | 'kitchen'; tenant: string; cashier: string; stations?: Map<string, string> }) {
  const when = new Date(order.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
  if (kind === 'kitchen') return <KitchenTickets order={order} stations={stations ?? new Map()} />;
  return (
    <div className="print-slip">
      <div className="ps-c">
        <b>{tenant}</b>
        <div>{order.outlet.name}</div>
        {kind === 'receipt' && order.outlet.address && <div>{order.outlet.address}</div>}
        {kind === 'receipt' && order.pricing.receiptHeader && <div>{order.pricing.receiptHeader}</div>}
      </div>
      <div className="ps-hr" />
      {order.offline?.pending ? (
        <div className="ps-row"><span>No. offline</span><b>{order.offline.ref}</b></div>
      ) : (
        <div className="ps-row"><span>No.</span><b>{orderNo(order.number)}</b></div>
      )}
      {order.offline?.ref && !order.offline.pending && <div className="ps-row"><span>Ref. offline</span><span>{order.offline.ref}</span></div>}
      <div className="ps-row"><span>{ORDER_TYPE_LABEL[order.type]}{order.tableLabel ? ` · Meja ${order.tableLabel}` : ''}</span><span>{when}</span></div>
      {order.customer ? (
        <div className="ps-row"><span>Member</span><span>{order.customer.name}{order.customer.tier ? ` · ${order.customer.tier}` : ''}</span></div>
      ) : order.customerName ? <div className="ps-row"><span>Pelanggan</span><span>{order.customerName}</span></div> : null}
      {kind === 'receipt' && <div className="ps-row"><span>Kasir</span><span>{cashier}</span></div>}
      <div className="ps-hr" />
      {order.items.map((i) => (
        <div key={i.id} className="ps-item">
          <div className="ps-row"><span>{i.qty}× {i.name}</span>{kind === 'receipt' && <span>{rp(i.gross)}</span>}</div>
          {i.modifiers.length > 0 && <div className="ps-sub">{i.modifiers.map((m) => m.name).join(', ')}</div>}
          {i.note && <div className="ps-sub">“{i.note}”</div>}
          {kind === 'receipt' && i.itemDiscount > 0 && <div className="ps-row ps-sub"><span>Diskon</span><span>−{rp(i.itemDiscount)}</span></div>}
        </div>
      ))}
      {kind === 'receipt' && (
        <>
          <div className="ps-hr" />
          <div className="ps-row"><span>Subtotal</span><span>{rp(order.subtotal)}</span></div>
          {(order.promotions ?? []).map((p, i) => (
            <div key={i} className="ps-row"><span>{p.source === 'reward' ? 'Tukar poin' : p.voucher ? 'Voucher' : 'Promo'} {p.name}</span><span>−{rp(p.amount)}</span></div>
          ))}
          {order.orderDiscount > 0 && <div className="ps-row"><span>Diskon order</span><span>−{rp(order.orderDiscount)}</span></div>}
          {order.service > 0 && <div className="ps-row"><span>Service {pctLabel(order.pricing.serviceRateBp)}%</span><span>{rp(order.service)}</span></div>}
          {order.tax > 0 && <div className="ps-row"><span>{order.pricing.taxName} {pctLabel(order.pricing.taxRateBp)}%</span><span>{rp(order.tax)}</span></div>}
          <div className="ps-row ps-total"><span>TOTAL</span><span>{rp(order.total)}</span></div>
          {order.payments.filter((p) => p.status === 'succeeded').map((p) => (
            <div key={p.id}>
              <div className="ps-row"><span>{METHOD_LABEL[p.method]}</span><span>{rp(p.tendered ?? p.amount)}</span></div>
              {p.change ? <div className="ps-row"><span>Kembali</span><span>{rp(p.change)}</span></div> : null}
            </div>
          ))}
          <div className="ps-row"><span>Status</span><span>{PAYMENT_LABEL[order.paymentStatus][0]}</span></div>
          {order.customer && order.paymentStatus === 'paid' ? <div className="ps-row"><span>Saldo poin</span><span>{order.customer.points}</span></div> : null}
          <div className="ps-hr" />
          {order.offline?.pending ? <div className="ps-c">Transaksi offline · nomor pesanan diberikan saat tersinkron</div> : <div className="ps-c">Kode pesanan {order.code}</div>}
          {order.pricing.receiptFooter && <div className="ps-c">{order.pricing.receiptFooter}</div>}
        </>
      )}
    </div>
  );
}

/**
 * Kitchen tickets for outlets without a KDS screen: one slip per station (Bar, Dapur, …) with the
 * table or takeaway, quantities, options and notes in large type; a page break between stations.
 */
function KitchenTickets({ order, stations }: { order: OrderDetail; stations: Map<string, string> }) {
  const items = order.items.filter((i) => i.status !== 'cancelled');
  const groups = new Map<string, typeof items>();
  for (const i of items) {
    const k = i.stationId ?? '';
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const when = new Date(order.sentToKitchenAt ?? order.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const list = [...groups.entries()];
  return (
    <div className="print-slip">
      {list.map(([sid, its], n) => (
        <div className="ps-ticket" key={sid || 'none'}>
          <div className="ps-st">{(stations.get(sid) ?? (sid ? 'Stasiun' : 'Dapur')).toUpperCase()}{list.length > 1 ? ` · ${n + 1}/${list.length}` : ''}</div>
          <div className="ps-row ps-big"><b>{order.offline?.pending ? order.offline.ref : orderNo(order.number)}</b><b>{order.tableLabel ? `MEJA ${order.tableLabel}` : ORDER_TYPE_LABEL[order.type].toUpperCase()}</b></div>
          <div className="ps-row"><span>{order.customerName ?? ''}{order.channel === 'self_order' ? ' · QR' : ''}</span><span>{when}</span></div>
          <div className="ps-hr" />
          {its.map((i) => (
            <div key={i.id} className="ps-item">
              <div className="ps-kq"><b>{i.qty}×</b> {i.name}</div>
              {i.modifiers.length > 0 && <div className="ps-sub">{i.modifiers.map((m) => m.name).join(', ')}</div>}
              {i.note && <div className="ps-sub">» {i.note}</div>}
            </div>
          ))}
          {order.note && <><div className="ps-hr" /><div className="ps-sub">Catatan: {order.note}</div></>}
          <div className="ps-hr" />
          <div className="ps-c">{order.offline?.pending ? 'OFFLINE' : order.code}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ held carts
function HeldModal() {
  const x = usePos();
  return (
    <Modal title="Pesanan ditahan" onClose={() => x.setModal(null)}>
      {x.held.length ? (
        <div>
          {x.held.map((h) => {
            const pr = priceCart(h, x.menu);
            return (
              <div key={h.clientRef} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 12, padding: '12px 16px', borderBottom: '1px solid var(--line)', alignItems: 'center' }}>
                <div>
                  <b className="h">{h.customerName || h.label}</b>{' '}
                  <span className="muted">· {ORDER_TYPE_LABEL[h.type]}{h.tableLabel ? ` · Meja ${h.tableLabel}` : ''} · ditahan {h.heldAt ? Math.max(0, Math.round((Date.now() - h.heldAt) / 60000)) : 0} mnt</span>
                  <div className="muted" style={{ fontSize: 13 }}>{h.lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}</div>
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <span className="h num">{pr.ok ? rp(pr.r.total) : '—'}</span>
                  <button className="btn dark" data-af onClick={() => x.resume(h.clientRef)}><Play size={14} {...IC} />Lanjutkan</button>
                </div>
              </div>
            );
          })}
          {x.cart.lines.length ? <p className="muted" style={{ padding: '10px 16px', margin: 0, fontSize: 12 }}>Pesanan aktif akan ditahan otomatis saat Anda melanjutkan pesanan lain.</p> : null}
        </div>
      ) : (
        <div className="empty">Tidak ada pesanan yang ditahan. Pesanan ditahan tersimpan di perangkat ini.</div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------ today's orders
function OrdersModal() {
  const x = usePos();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['pos-orders', q],
    queryFn: () => api.get<Page<OrderListItem>>(`/pos/orders${qs({ q, pageSize: 50 })}`),
    refetchInterval: 15_000,
  });
  const tone = (t: string) => (t === 'success' ? 'b-ok' : t === 'warning' ? 'b-warn' : t === 'danger' ? 'b-bad' : t === 'info' ? 'b-info' : 'b-neu');
  if (open) return <OrderInspector id={open} onBack={() => { setOpen(null); qc.invalidateQueries({ queryKey: ['pos-orders'] }); }} />;
  return (
    <Modal wide title="Pesanan hari ini" onClose={() => x.setModal(null)}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
        <label className="search">
          <Search size={18} {...IC} />
          <input className="field" type="search" data-af placeholder="Cari nomor, kode pesanan, atau nama pelanggan" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      {list.isLoading ? <div className="empty">Memuat…</div> : !list.data?.items.length ? (
        <div className="empty">{q ? 'Tidak ada pesanan yang cocok.' : 'Belum ada pesanan hari ini.'}</div>
      ) : (
        <div style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>{['No.', 'Tipe', 'Pembayaran', 'Pesanan', 'Total', ''].map((h) => <th key={h} style={{ textAlign: h === 'Total' ? 'right' : 'left', padding: '8px 12px', borderBottom: '1px solid var(--line2)', color: 'var(--ink2)', fontWeight: 600 }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {list.data.items.map((o) => {
                const [pl, pt] = PAYMENT_LABEL[o.paymentStatus];
                const [fl, ft] = FULFILLMENT_LABEL[o.fulfillmentStatus];
                return (
                  <tr key={o.id} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td style={{ padding: '10px 12px' }}><b className="num">{orderNo(o.number)}</b><div className="muted" style={{ fontSize: 12 }}>{o.code}{o.customerName ? ` · ${o.customerName}` : ''}</div></td>
                    <td style={{ padding: '10px 12px' }}>{ORDER_TYPE_LABEL[o.type]}{o.tableLabel ? ` · Meja ${o.tableLabel}` : ''}</td>
                    <td style={{ padding: '10px 12px' }}><span className={`badge ${tone(pt)}`}><i />{pl}</span></td>
                    <td style={{ padding: '10px 12px' }}><span className={`badge b-sq ${tone(ft)}`}><i />{fl}</span></td>
                    <td className="num" style={{ padding: '10px 12px', textAlign: 'right' }}>{rp(o.total)}</td>
                    <td style={{ padding: '6px 12px', textAlign: 'right' }}><button className="btn sm" onClick={() => setOpen(o.id)}>Buka</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

export function OrderInspector({ id, onBack }: { id: string; onBack: () => void }) {
  const x = usePos();
  const stations = useStationNames(x.dev.outlet.id);
  const qc = useQueryClient();
  const o = useQuery({ queryKey: ['pos-order', id], queryFn: () => api.get<OrderDetail>(`/orders/${id}`) });
  const [mode, setMode] = useState<'void' | 'refund' | null>(null);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [print, setPrint] = useState<'receipt' | 'kitchen' | null>(null);
  useEffect(() => {
    if (!print) return;
    const t = setTimeout(() => { window.print(); setPrint(null); }, 50);
    return () => clearTimeout(t);
  }, [print]);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['pos-order', id] });
    qc.invalidateQueries({ queryKey: ['pos-orders-open'] });
    qc.invalidateQueries({ queryKey: ['pos-selforders'] });
  };
  const now = useNow(1000);
  const step = useMutation({
    mutationFn: (to: string) => api.patch<OrderDetail>(`/orders/${id}/fulfillment`, { status: to }),
    onSuccess: refresh,
    onError: (e) => toast.error(errMsg(e)),
  });
  /** Runs a sensitive action; asks a manager for a PIN when the server says approval is needed. */
  const sensitive = async (run: (approver?: Approver) => Promise<unknown>, why: string) => {
    setError('');
    let approver: Approver | undefined;
    for (;;) {
      try {
        await run(approver);
        refresh();
        setMode(null);
        setReason('');
        setAmount('');
        toast.success('Tersimpan');
        return;
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'APPROVAL_REQUIRED' || (e.code === 'APPROVAL_DENIED' && approver))) {
          if (e.code === 'APPROVAL_DENIED') toast.error(e.message);
          try {
            approver = await x.requireApproval(why);
            continue;
          } catch {
            setError('Belum disetujui manager.');
            return;
          }
        }
        setError(errMsg(e));
        return;
      }
    }
  };
  const refundKey = useRef(newKey());
  if (!o.data) return <Modal title="Pesanan" onClose={onBack}><div className="empty">{o.error ? errMsg(o.error) : 'Memuat…'}</div></Modal>;
  const d = o.data;
  const next = d.sentToKitchenAt ? NEXT_STEP[d.fulfillmentStatus] : undefined;
  const refundable = d.paidTotal - d.refundedTotal;
  const [pl] = PAYMENT_LABEL[d.paymentStatus];
  const [fl] = FULFILLMENT_LABEL[d.fulfillmentStatus];
  const selfOrder = d.channel === 'self_order';
  const expiresIn = d.expiresAt && d.paidTotal === 0 && d.fulfillmentStatus !== 'cancelled' ? new Date(d.expiresAt).getTime() - now : null;
  const lapsed = selfOrder && d.paidTotal === 0 && ((expiresIn !== null && expiresIn <= 0) || (d.fulfillmentStatus === 'cancelled' && !!d.cancelReason?.startsWith('Kedaluwarsa')));
  return (
    <Modal
      wide
      title={`Pesanan ${orderNo(d.number)} · ${d.code}`}
      onClose={() => x.setModal(null)}
      foot={
        <>
          <button className="btn" onClick={onBack}><ArrowLeft size={16} {...IC} />Daftar</button>
          <button className="btn" onClick={() => setPrint('receipt')}><Printer size={16} {...IC} />Struk</button>
          <button className="btn" onClick={() => setPrint('kitchen')}><Printer size={16} {...IC} />Tiket dapur</button>
          <span style={{ flex: 1 }} />
          {d.paidTotal === 0 && d.fulfillmentStatus !== 'cancelled' && <button className="btn danger" onClick={() => setMode('void')}>Batalkan</button>}
          {refundable > 0 && <button className="btn" onClick={() => { setMode('refund'); setAmount(String(refundable)); }}>Refund</button>}
          {next && d.fulfillmentStatus !== 'cancelled' && <button className="btn dark" disabled={step.isPending} onClick={() => step.mutate(next[0])}><Check size={16} {...IC} />{next[1]}</button>}
          {lapsed && <button className="btn dark" onClick={() => x.reorder(d)}><Play size={16} {...IC} />Buat ulang di kasir</button>}
          {d.due > 0 && d.fulfillmentStatus !== 'cancelled' && d.refundedTotal === 0 && !lapsed && <button className="btn pri" data-af onClick={() => x.setModal({ k: 'pay', target: d })}>Bayar {rp(d.due)}</button>}
        </>
      }
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 300px' }}>
        <div>
          {d.items.map((i) => (
            <div key={i.id} className="lnb" style={{ borderBottom: '1px solid var(--line)' }}>
              <span className="lnq num">{i.qty}×</span>
              <span>
                <span className="lnn">{i.name}</span>
                {i.modifiers.length > 0 && <span className="lnm" style={{ display: 'block' }}>{i.modifiers.map((m) => m.name).join(' · ')}</span>}
                {i.note && <span className="lnm" style={{ display: 'block' }}>“{i.note}”</span>}
                {i.discountRule && <span className="lnd" style={{ display: 'block' }}>Diskon {discountLabel(i.discountRule)} · −{rp(i.itemDiscount)}</span>}
              </span>
              <span className="lnp num">{rp(i.gross - i.itemDiscount)}</span>
            </div>
          ))}
        </div>
        <div style={{ borderLeft: '1px solid var(--line)', padding: 16, display: 'grid', gap: 12, alignContent: 'start', background: 'var(--raised)' }}>
          {selfOrder && (
            <div className={`so-card${lapsed ? ' lapsed' : ''}`}>
              <div className="so-k"><QrCode size={14} {...IC} />Self-order{d.tableLabel ? ` · Meja ${d.tableLabel}` : ''}</div>
              <b className="h">{d.customerName ?? 'Tamu'}</b>
              {d.customerPhone && <a className="so-ph num" href={`tel:${d.customerPhone}`}>{d.customerPhone}</a>}
              {d.note && <span className="so-note">“{d.note}”</span>}
              {lapsed ? (
                <span className="badge b-bad">Kedaluwarsa, belum dibayar</span>
              ) : expiresIn !== null ? (
                <span className={`badge ${expiresIn < 3 * 60_000 ? 'b-bad' : expiresIn < 6 * 60_000 ? 'b-warn' : 'b-neu'}`}>Batas bayar <span className="num">{Math.floor(expiresIn / 60000)}:{String(Math.floor((expiresIn % 60000) / 1000)).padStart(2, '0')}</span></span>
              ) : null}
            </div>
          )}
          <div className="stat" style={{ gridTemplateColumns: '1fr' }}>
            <div><small>Pembayaran</small><b>{pl}</b><small>Dibayar {rp(d.paidTotal)}{d.refundedTotal ? ` · refund ${rp(d.refundedTotal)}` : ''}</small></div>
            <div style={{ borderLeft: 0, borderTop: '1px solid var(--line)' }}><small>Pesanan</small><b>{fl}</b><small>{ORDER_TYPE_LABEL[d.type]}{d.tableLabel ? ` · Meja ${d.tableLabel}` : ''}{!d.sentToKitchenAt && d.fulfillmentStatus === 'pending' ? ' · masuk dapur setelah lunas' : ''}</small></div>
          </div>
          {d.customer && (
            <div className="mbr-card" aria-label={`Member ${d.customer.name}`}>
              <span className="mbr-av" style={d.customer.tierColor ? { background: d.customer.tierColor } : undefined} aria-hidden>{d.customer.name.slice(0, 1).toUpperCase()}</span>
              <span className="mbr-who"><b>{d.customer.name}</b><small>{d.customer.phone}{d.customer.tier ? ` · ${d.customer.tier}` : ''}</small></span>
              <span className="mbr-pts"><b className="num">{d.customer.points}</b><small>poin</small></span>
            </div>
          )}
          <div className="ledger">
            <div><span className="lk">Subtotal</span><span className="num">{rp(d.subtotal)}</span></div>
            {(d.promotions ?? []).map((p, i) => (
              <div key={i} className="neg"><span>{p.source === 'reward' ? 'Tukar poin' : p.voucher ? 'Voucher' : 'Promo'} · {p.name}</span><span className="num">−{rp(p.amount)}</span></div>
            ))}
            {d.orderDiscount ? <div className="neg"><span>Diskon order</span><span className="num">−{rp(d.orderDiscount)}</span></div> : null}
            {d.service ? <div><span className="lk">Service</span><span className="num">{rp(d.service)}</span></div> : null}
            {d.tax ? <div><span className="lk">{d.pricing.taxName}</span><span className="num">{rp(d.tax)}</span></div> : null}
          </div>
          <div className="total"><span>Total</span><strong className="num" style={{ fontSize: 26 }}>{rp(d.total)}</strong></div>
          {mode && (
            <form className="disc" onSubmit={(e) => {
              e.preventDefault();
              if (mode === 'void') sensitive((a) => api.post(`/orders/${id}/void`, { reason, ...(a ? { approver: a } : {}) }), 'Pembatalan pesanan butuh persetujuan manager');
              else
                sensitive(async (a) => {
                  const res = await fetch(`/api/v1/orders/${id}/refunds`, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': refundKey.current },
                    body: JSON.stringify({ amount: parseInt(amount || '0', 10), reason, ...(a ? { approver: a } : {}) }),
                  });
                  const body = await res.json();
                  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Refund gagal');
                  refundKey.current = newKey();
                }, 'Refund butuh persetujuan manager');
            }}>
              <b style={{ fontSize: 13 }}>{mode === 'void' ? 'Batalkan pesanan belum dibayar' : `Refund tunai (maks. ${rp(refundable)})`}</b>
              {mode === 'refund' && <input className="field" inputMode="numeric" aria-label="Nominal refund" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />}
              <input className="field" aria-label="Alasan" placeholder="Alasan (wajib)" value={reason} onChange={(e) => setReason(e.target.value)} />
              {error && <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{error}</div>}
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn sm" type="button" onClick={() => { setMode(null); setError(''); }}>Batal</button>
                <button className="btn sm danger" type="submit" disabled={reason.trim().length < 3}>{mode === 'void' ? 'Batalkan pesanan' : 'Refund'}</button>
              </div>
            </form>
          )}
        </div>
      </div>
      {print && createPortal(<PrintSlip order={d} kind={print} tenant={x.dev.tenant.name} cashier={x.operator.name} stations={stations} />, document.body)}
    </Modal>
  );
}

// ------------------------------------------------------------ sold-out toggles
function StockModal() {
  const x = usePos();
  const canToggle = x.operator.permissions.includes('catalog.availability');
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (id: string, isAvailable: boolean) => {
    setBusy(id);
    try {
      await api.post('/catalog/availability', { outletId: x.dev.outlet.id, productId: id, isAvailable });
      x.refreshMenu();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal title="Stok menu hari ini" onClose={() => x.setModal(null)}>
      {!canToggle && <div className="notice" style={{ margin: 16 }}><Info size={16} {...IC} />Role Anda tidak bisa mengubah status habis.</div>}
      <div>
        {x.menu.products.map((p) => (
          <div key={p.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 12, padding: '10px 16px', borderBottom: '1px solid var(--line)', alignItems: 'center' }}>
            <div><b>{p.name}</b> <span className="muted" style={{ fontSize: 12 }}>{p.sku}</span></div>
            <div className="seg" style={{ width: 200 }} role="group" aria-label={`Status ${p.name}`}>
              <button aria-pressed={p.isAvailable} disabled={!canToggle || busy === p.id} onClick={() => !p.isAvailable && toggle(p.id, true)}>Tersedia</button>
              <button aria-pressed={!p.isAvailable} disabled={!canToggle || busy === p.id} onClick={() => p.isAvailable && toggle(p.id, false)}>Habis</button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ manager approval
function ApproveModal() {
  const x = usePos();
  const ap = x.approval!;
  const reason = ap.reason;
  const [who, setWho] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const close = () => {
    ap.reject(new Error('Persetujuan dibatalkan'));
    x.closeApproval();
  };
  const press = (k: string) => {
    const next = k === 'del' ? pin.slice(0, -1) : (pin + k).slice(0, 6);
    setPin(next);
    if (next.length === 6 && who) {
      x.closeApproval();
      ap.resolve({ membershipId: who, pin: next });
    }
  };
  const person = x.dev.staff.find((s) => s.membershipId === who);
  return (
    <Modal title="Persetujuan manager" onClose={close}>
      <div style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div className="notice"><Lock size={16} {...IC} /><span>{reason}. Manager atau owner memasukkan PIN miliknya sendiri. Persetujuan dicatat di audit log.</span></div>
        {!who ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: 8 }}>
            {x.dev.staff.map((s) => (
              <button key={s.membershipId} className="opt" style={{ minHeight: 56 }} onClick={() => setWho(s.membershipId)}>
                <span><b>{s.name}</b><small style={{ display: 'block' }}>{s.roleName}</small></span>
              </button>
            ))}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button className="btn sm" onClick={() => { setWho(null); setPin(''); }}><ArrowLeft size={14} {...IC} />Ganti</button>
              <b>{person?.name}</b>
              <span style={{ display: 'flex', gap: 8, marginLeft: 'auto' }} aria-label={`${pin.length} dari 6 digit`}>
                {Array.from({ length: 6 }).map((_, i) => <span key={i} style={{ width: 12, height: 12, borderRadius: 3, border: '2px solid var(--edge)', background: i < pin.length ? 'var(--shell)' : 'transparent' }} />)}
              </span>
            </div>
            <div className="keys" role="group" aria-label="PIN manager" style={{ borderRadius: 6, overflow: 'hidden' }}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k) =>
                k === '' ? <span key="b" style={{ background: 'var(--surf)' }} /> : (
                  <button key={k} aria-label={k === 'del' ? 'Hapus digit' : k} onClick={() => press(k)}>{k === 'del' ? <Delete size={22} {...IC} style={{ margin: 'auto' }} /> : k}</button>
                ),
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
