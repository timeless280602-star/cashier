'use client';
import { useQuery } from '@tanstack/react-query';
import { priceOrder, PricingError, problemMessage, resolveSelection } from '@tenant-os/domain';
import { AlertTriangle, ArrowRight, Check, Clock, Minus, Plus, Receipt, ShoppingBag, Store, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';
import { myOrders, rememberOrder, saveGuest, savedGuest, type GuestMenu, type GuestProduct, type TrackView } from '@/lib/guest';
import { mediaUrl, newKey, rp } from '@/lib/sales';

const IC = { strokeWidth: 1.9, 'aria-hidden': true, className: 'ic' } as const;

interface Line {
  key: string;
  productId: string;
  optionIds: string[];
  qty: number;
  note: string;
}

const initials = (s: string) => s.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const cartKey = (token: string) => `tos:guest:cart:${token}`;

export function GuestMenuPage({ token }: { token: string }) {
  const router = useRouter();
  const menu = useQuery({ queryKey: ['guest-menu', token], queryFn: () => api.get<GuestMenu>(`/public/so/${token}`), retry: false, refetchInterval: 120_000 });
  const [lines, setLines] = useState<Line[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pick, setPick] = useState<GuestProduct | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [mine, setMine] = useState(0);
  const [cat, setCat] = useState<string | null>(null);

  // the cart survives a reload or a quick look at another app
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(cartKey(token));
      if (raw) setLines(JSON.parse(raw));
    } catch {
      /* ignore */
    }
    setMine(myOrders().length);
    setLoaded(true);
  }, [token]);
  useEffect(() => {
    if (!loaded) return;
    try {
      sessionStorage.setItem(cartKey(token), JSON.stringify(lines));
    } catch {
      /* ignore */
    }
  }, [lines, loaded, token]);

  const m = menu.data;
  const byId = useMemo(() => new Map((m?.products ?? []).map((p) => [p.id, p])), [m]);
  // lines whose product disappeared or sold out are dropped when the menu refreshes
  useEffect(() => {
    if (!m) return;
    setLines((ls) => ls.filter((l) => byId.get(l.productId)?.isAvailable));
  }, [m, byId]);

  if (menu.isLoading) return <Skeleton />;
  if (menu.error || !m) {
    const e = menu.error as ApiError | undefined;
    return (
      <div className="wrap center">
        <div style={{ display: 'grid', gap: 10, justifyItems: 'center' }}>
          <Store size={40} {...IC} style={{ color: 'var(--muted)' }} />
          <h1 className="h" style={{ margin: 0, fontSize: 20 }}>{e?.code === 'SELF_ORDER_OFF' ? 'Pemesanan QR sedang ditutup' : e?.status === 404 ? 'Kode QR ini tidak berlaku' : 'Menu belum bisa dimuat'}</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 320 }}>
            {e?.code === 'SELF_ORDER_OFF' ? e.message : e?.status === 404 ? 'Mungkin QR-nya sudah diganti. Minta kode QR terbaru ke staf, atau pesan langsung di kasir.' : 'Periksa koneksi internet lalu coba lagi.'}
          </p>
          {e?.status !== 404 && e?.code !== 'SELF_ORDER_OFF' && <button className="btn" onClick={() => menu.refetch()}>Coba lagi</button>}
        </div>
      </div>
    );
  }

  const unit = (l: Line) => {
    const p = byId.get(l.productId);
    return p ? resolveSelection(p.price, p.groups, l.optionIds).unitPrice : 0;
  };
  const count = lines.reduce((n, l) => n + l.qty, 0);
  const sections = [
    ...m.categories.map((c) => ({ id: c.id, name: c.name, items: m.products.filter((p) => p.categoryId === c.id) })),
    { id: 'other', name: 'Lainnya', items: m.products.filter((p) => !p.categoryId || !m.categories.some((c) => c.id === p.categoryId)) },
  ].filter((s) => s.items.length);
  const inCart = (id: string) => lines.filter((l) => l.productId === id).reduce((n, l) => n + l.qty, 0);
  const quickAdd = (p: GuestProduct) => {
    if (!p.isAvailable) return;
    if (p.groups.length) return setPick(p);
    addLine(p, [], 1, '');
  };
  const addLine = (p: GuestProduct, optionIds: string[], qty: number, note: string) => {
    setLines((ls) => {
      const same = ls.find((l) => l.productId === p.id && l.optionIds.join() === optionIds.join() && l.note === note);
      if (same) return ls.map((l) => (l === same ? { ...l, qty: Math.min(50, l.qty + qty) } : l));
      return [...ls, { key: newKey(), productId: p.id, optionIds, qty, note }];
    });
    setPick(null);
  };
  let preview: { total: number } | null = null;
  try {
    preview = lines.length ? priceOrder({ type: m.orderTypes[0]!, lines: lines.map((l) => ({ unitPrice: unit(l), qty: l.qty })) }, m.pricing) : null;
  } catch {
    preview = null;
  }

  return (
    <div className="wrap">
      <header className="mast">
        <div className="row1">
          <span className="mono" style={{ background: m.business.brandColor }} aria-hidden>{initials(m.business.name)}</span>
          <h1>{m.business.name}</h1>
        </div>
        <div className="row2">
          <span>{m.outlet.name}</span>
          {m.table ? <span className="chip">Meja {m.table.label}</span> : <span className="chip">Pesan di konter</span>}
        </div>
        <div className="pay">
          <Receipt size={16} {...IC} />
          <span>{m.kitchenAfterPaid ? <>Pesan di sini, <b>bayar di kasir</b>. Pesanan dibuat setelah dibayar.</> : <>Pesan di sini, pesanan langsung dibuat. <b>Bayar di kasir</b> setelah selesai.</>}</span>
        </div>
        {mine > 0 && (
          <button className="mine" onClick={() => router.push(`/t/${myOrders()[0]!.track}`)}><ShoppingBag size={14} {...IC} />Pesanan saya</button>
        )}
      </header>

      <nav className="cats" aria-label="Kategori">
        {sections.map((s) => (
          <button
            key={s.id}
            aria-pressed={cat === s.id}
            onClick={() => {
              setCat(s.id);
              document.getElementById(`sec-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            {s.name}
          </button>
        ))}
      </nav>

      {sections.map((s) => (
        <section key={s.id} id={`sec-${s.id}`} className="sec" aria-labelledby={`h-${s.id}`}>
          <h2 id={`h-${s.id}`}><span>{s.name}</span><span className="num">{s.items.length}</span></h2>
          <ul className="items">
            {s.items.map((p) => {
              const n = inCart(p.id);
              const from = p.groups.some((g) => g.options.some((o) => o.priceDelta > 0));
              return (
                <li key={p.id}>
                  <button className={`item${p.isAvailable ? '' : ' out'}`} onClick={() => quickAdd(p)} disabled={!p.isAvailable} aria-label={`${p.name}, ${rp(p.price)}${p.isAvailable ? '' : ', habis'}${n ? `, ${n} di keranjang` : ''}`}>
                    <span>
                      <span className="nm">{p.name}</span>
                      {p.description && <span className="ds">{p.description}</span>}
                      <span className="pr" style={{ display: 'block' }}>{rp(p.price)}{from && <small>+ pilihan</small>}</span>
                      {!p.isAvailable && <span className="soldout">Habis</span>}
                    </span>
                    <span className="ph">
                      {p.imageKey ? <img className="img" src={mediaUrl(p.imageKey, true)} alt="" loading="lazy" /> : <span className="img">{initials(p.name)}</span>}
                      {p.isAvailable && (n ? <span className="qn num">{n}</span> : <span className="add"><Plus size={20} {...IC} /></span>)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="foot">Harga sudah termasuk pilihan yang Anda tambahkan. Pajak dan service dihitung di ringkasan pesanan.</p>

      {count > 0 && !checkout && (
        <div className="bar">
          <div className="in">
            <span className="ct"><small>{count} item</small><b>{preview ? rp(preview.total) : '—'}</b></span>
            <button className="btn pri go" onClick={() => setCheckout(true)}>Lihat pesanan<ArrowRight size={18} {...IC} /></button>
          </div>
        </div>
      )}

      {pick && <OptionSheet p={pick} onClose={() => setPick(null)} onAdd={(ids, qty, note) => addLine(pick, ids, qty, note)} />}
      {checkout && (
        <Checkout
          token={token}
          menu={m}
          lines={lines}
          unit={unit}
          byId={byId}
          setLines={setLines}
          onClose={() => setCheckout(false)}
          onMenuStale={() => menu.refetch()}
          onDone={(o) => {
            rememberOrder({ track: o.trackToken!, point: token, code: o.code, business: m.business.name, at: Date.now() });
            setLines([]);
            try {
              sessionStorage.removeItem(cartKey(token));
            } catch {
              /* ignore */
            }
            router.push(`/t/${o.trackToken}`);
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------ option sheet
function Sheet({ title, onClose, children, foot, hero }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; hero?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-af]')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="grab" aria-hidden />
        <header><h2>{title}</h2><button className="x" aria-label="Tutup" onClick={onClose}><X size={18} {...IC} /></button></header>
        <div className="sb">{hero}{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </div>
  );
}

function OptionSheet({ p, onClose, onAdd }: { p: GuestProduct; onClose: () => void; onAdd: (optionIds: string[], qty: number, note: string) => void }) {
  const [ids, setIds] = useState<string[]>(() => p.groups.flatMap((g) => g.options.filter((o) => o.isDefault && o.isAvailable !== false).map((o) => o.id)));
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const sel = resolveSelection(p.price, p.groups, ids);
  const toggle = (g: GuestProduct['groups'][number], id: string) =>
    setIds((cur) => {
      const inGroup = new Set(g.options.map((o) => o.id));
      if (g.maxSelect === 1) return [...cur.filter((x) => !inGroup.has(x)), id];
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      if (cur.filter((x) => inGroup.has(x)).length >= g.maxSelect) return cur;
      return [...cur, id];
    });
  return (
    <Sheet
      title={p.name}
      onClose={onClose}
      hero={p.imageKey ? <div className="hero"><img src={mediaUrl(p.imageKey)} alt="" /></div> : undefined}
      foot={
        <>
          {sel.problems.length > 0 && <div className="err" role="status"><AlertTriangle size={14} {...IC} />{problemMessage(sel.problems[0]!)}</div>}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <Stepper value={qty} onChange={setQty} label={p.name} />
            <button className="btn pri" style={{ flex: 1 }} disabled={sel.problems.length > 0} onClick={() => onAdd(sel.modifiers.map((m) => m.optionId), qty, note.trim())}>
              Tambah · <span className="num">{rp(sel.unitPrice * qty)}</span>
            </button>
          </div>
        </>
      }
    >
      {p.description && <p className="muted" style={{ margin: '0 0 10px', fontSize: 14 }}>{p.description}</p>}
      {p.groups.map((g) => {
        const radio = g.maxSelect === 1;
        return (
          <div className="grp" key={g.id} role="group" aria-label={g.name}>
            <h3>
              <span>{g.name}</span>
              <em className={g.minSelect > 0 ? 'req' : ''}>{g.minSelect > 0 ? (radio ? 'Wajib pilih 1' : `Wajib, min. ${g.minSelect}`) : radio ? 'Opsional' : `Opsional, maks. ${g.maxSelect}`}</em>
            </h3>
            {g.options.map((o) => {
              const on = ids.includes(o.id);
              return (
                <button key={o.id} className="opt" aria-pressed={on} disabled={o.isAvailable === false} onClick={() => toggle(g, o.id)}>
                  <span className={`mk ${radio ? 'radio' : 'check'}`}>{!radio && on && <Check size={14} strokeWidth={3} aria-hidden />}</span>
                  <span>{o.name}{o.isAvailable === false && <small> · habis</small>}</span>
                  <small>{o.priceDelta ? `+${rp(o.priceDelta)}` : ''}</small>
                </button>
              );
            })}
          </div>
        );
      })}
      <div className="grp">
        <label className="lab">Catatan untuk dapur <small>opsional, mis. “tanpa es”, “pedas sedang”</small>
          <input className="field" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
    </Sheet>
  );
}

function Stepper({ value, onChange, label, min = 1 }: { value: number; onChange: (n: number) => void; label: string; min?: number }) {
  return (
    <span className="step">
      <button aria-label={`Kurangi ${label}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}><Minus size={16} {...IC} /></button>
      <output aria-live="polite">{value}</output>
      <button aria-label={`Tambah ${label}`} disabled={value >= 50} onClick={() => onChange(Math.min(50, value + 1))}><Plus size={16} {...IC} /></button>
    </span>
  );
}

// ------------------------------------------------------------ checkout
function Checkout({
  token,
  menu: m,
  lines,
  unit,
  byId,
  setLines,
  onClose,
  onDone,
  onMenuStale,
}: {
  token: string;
  menu: GuestMenu;
  lines: Line[];
  unit: (l: Line) => number;
  byId: Map<string, GuestProduct>;
  setLines: (f: (ls: Line[]) => Line[]) => void;
  onClose: () => void;
  onDone: (o: TrackView) => void;
  onMenuStale: () => void;
}) {
  const [type, setType] = useState<'dine_in' | 'takeaway'>(m.orderTypes[0]!);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef(newKey());
  useEffect(() => {
    const g = savedGuest();
    setName(g.name);
    setPhone(g.phone);
  }, []);
  // any change to the order is a new submission
  useEffect(() => {
    ref.current = newKey();
  }, [lines, type, name, phone, note]);

  let priced: ReturnType<typeof priceOrder> | null = null;
  try {
    priced = lines.length ? priceOrder({ type, lines: lines.map((l) => ({ unitPrice: unit(l), qty: l.qty })) }, m.pricing) : null;
  } catch (e) {
    if (!(e instanceof PricingError)) throw e;
  }
  const modText = (l: Line) => {
    const p = byId.get(l.productId);
    if (!p) return '';
    return resolveSelection(p.price, p.groups, l.optionIds).modifiers.map((x) => x.name).join(' · ');
  };
  const submit = async () => {
    setErr('');
    if (!name.trim()) return setErr('Isi nama supaya kasir bisa memanggil Anda.');
    if (!priced) return;
    setBusy(true);
    try {
      const o = await api.post<TrackView>(`/public/so/${token}/orders`, {
        clientRef: ref.current,
        type,
        customerName: name.trim(),
        customerPhone: phone.trim() || null,
        note: note.trim() || null,
        lines: lines.map((l) => ({ productId: l.productId, qty: l.qty, optionIds: l.optionIds, note: l.note || null })),
        expectedTotal: priced.total,
      });
      saveGuest({ name: name.trim(), phone: phone.trim() });
      if (navigator.vibrate) navigator.vibrate(30);
      onDone(o);
    } catch (e) {
      if (e instanceof ApiError && ['TOTAL_MISMATCH', 'PRODUCT_SOLD_OUT', 'PRODUCT_NOT_SOLD_HERE', 'INVALID_MODIFIERS'].includes(e.code)) {
        onMenuStale();
        setErr(e.code === 'TOTAL_MISMATCH' ? 'Harga menu baru saja berubah. Cek lagi totalnya lalu kirim ulang.' : e.message);
      } else if (e instanceof ApiError && e.details?.fields) {
        setErr(Object.values(e.details.fields)[0] ?? e.message);
      } else setErr(e instanceof Error ? e.message : 'Pesanan gagal dikirim');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="Pesanan Anda"
      onClose={onClose}
      foot={
        <>
          {err && <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{err}</div>}
          <button className="btn pri blk" disabled={busy || !priced || !lines.length} onClick={submit}>
            {busy ? 'Mengirim…' : <>Kirim pesanan · <span className="num">{priced ? rp(priced.total) : '—'}</span></>}
          </button>
        </>
      }
    >
      <ul className="lines">
        {lines.map((l) => {
          const p = byId.get(l.productId);
          if (!p) return null;
          return (
            <li className="line" key={l.key}>
              <span>
                <span className="ln">{p.name}</span>
                {modText(l) && <span className="lm" style={{ display: 'block' }}>{modText(l)}</span>}
                {l.note && <span className="lm" style={{ display: 'block' }}>“{l.note}”</span>}
              </span>
              <span className="lp">{rp(unit(l) * l.qty)}</span>
              <span className="lr">
                <Stepper value={l.qty} min={0} label={p.name} onChange={(n) => setLines((ls) => (n <= 0 ? ls.filter((x) => x.key !== l.key) : ls.map((x) => (x.key === l.key ? { ...x, qty: n } : x))))} />
                <span className="muted num" style={{ fontSize: 13 }}>{rp(unit(l))} / item</span>
              </span>
            </li>
          );
        })}
      </ul>
      {!lines.length && <p className="muted" style={{ textAlign: 'center', padding: '24px 0' }}>Keranjang kosong. Tutup lalu pilih menu.</p>}
      {priced && (
        <div className="ledger">
          <div><span>Subtotal</span><span className="num">{rp(priced.subtotal)}</span></div>
          {priced.service > 0 && <div><span>Service</span><span className="num">{rp(priced.service)}</span></div>}
          {priced.tax > 0 && <div><span>{m.pricing.taxName}</span><span className="num">{rp(priced.tax)}</span></div>}
          <div className="tot"><span>Total</span><span className="num">{rp(priced.total)}</span></div>
        </div>
      )}
      <div className="form">
        {m.orderTypes.length > 1 && (
          <div className="seg" role="group" aria-label="Jenis pesanan">
            <button aria-pressed={type === 'dine_in'} onClick={() => setType('dine_in')}>Makan di sini</button>
            <button aria-pressed={type === 'takeaway'} onClick={() => setType('takeaway')}>Bawa pulang</button>
          </div>
        )}
        <label className="lab">Nama <small>dipanggil saat pesanan siap</small>
          <input className="field" data-af autoComplete="given-name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="lab">Nomor HP <small>opsional, kalau kasir perlu menghubungi Anda</small>
          <input className="field" type="tel" inputMode="tel" autoComplete="tel" maxLength={20} placeholder="08…" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="lab">Catatan pesanan <small>opsional</small>
          <textarea className="field" maxLength={200} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className={`note${m.kitchenAfterPaid ? ' warn' : ''}`}>
          <Clock size={16} {...IC} />
          <span>
            {m.kitchenAfterPaid
              ? <>Setelah mengirim, tunjukkan <b>kode pesanan</b> ke kasir dan bayar dalam <b>{m.expiryMin} menit</b>. Pesanan dibuat setelah lunas; yang tidak dibayar batal otomatis.</>
              : <>Pesanan langsung dikirim ke dapur. Bayar di kasir dengan menunjukkan kode pesanan.</>}
          </span>
        </div>
      </div>
    </Sheet>
  );
}

function Skeleton() {
  return (
    <div className="wrap" aria-busy="true" aria-label="Memuat menu">
      <div className="mast" style={{ height: 150 }} />
      <div style={{ padding: 18, display: 'grid', gap: 14 }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 96px', gap: 14 }}>
            <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}><div className="skel" style={{ height: 16, width: '70%' }} /><div className="skel" style={{ height: 12 }} /><div className="skel" style={{ height: 14, width: 80 }} /></div>
            <div className="skel" style={{ height: 96 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
