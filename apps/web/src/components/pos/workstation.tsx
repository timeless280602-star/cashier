'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Discount, OrderType } from '@tenant-os/domain';
import {
  AlertTriangle,
  Bike,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CloudOff,
  CloudUpload,
  Coffee,
  Croissant,
  CupSoda,
  LayoutGrid,
  List,
  Lock,
  Monitor,
  Pause,
  Plus,
  Minus,
  Receipt,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  Tag,
  Trash2,
  User,
  UtensilsCrossed,
  Wifi,
  WifiOff,
  PackageX,
  Pencil,
  Armchair,
  Send,
  QrCode,
  X,
  Printer,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, isNetworkError } from '@/lib/api';
import { cacheGet, cachePut } from '@/lib/offline/idb';
import { useReachable } from '@/lib/offline/net';
import { useSync } from '@/lib/offline/outbox';
import { mediaUrl, ORDER_TYPE_LABEL, pctLabel, rp, type MenuProduct, type OrderDetail, type PosMenu } from '@/lib/sales';
import { discountLabel, edited, emptyCart, lineFor, lineGross, loadStash, offlineIssue, priceCart, sameLine, saveStash, type Cart, type CartLine } from './cart';
import { posTourSteps, Tour, useTour } from '@/components/tour';
import { useLook } from '@/lib/appearance';
import type { Me } from '@/lib/api';
import { PosContext, usePos, type Approver, type DeviceInfo, type Modal, type PosX } from './context';
import { Dialogs, DiscountEditor } from './dialogs';
import { FloorPane, TableInspector } from './floor';
import { useLive } from '@/lib/realtime';
import { useNow } from '@/lib/operations';
import { MemberBar, PromoLedger } from './members';
import { chime, useScanWedge, useSelfOrderQueue } from './selforder';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;

/** Who is selling: the signed-in staff member (online session, or the offline PIN check). */
export interface Operator {
  name: string;
  permissions: string[];
  membershipId: string;
}

/** The menu from the server, kept on the device; offline the till sells from the last copy it saw. */
async function loadMenu(deviceId: string): Promise<PosMenu> {
  const key = `menu:${deviceId}`;
  try {
    const m = await api.get<PosMenu>('/pos/menu');
    await cachePut(key, { ...m, savedAt: Date.now() });
    return m;
  } catch (e) {
    if (isNetworkError(e)) {
      const c = await cacheGet<PosMenu>(key);
      if (c) return { ...c, cached: true };
      throw new ApiError(0, 'NETWORK', 'Menu belum pernah tersimpan di perangkat ini. Sambungkan ke internet sekali untuk memuatnya.');
    }
    throw e;
  }
}

export function Workstation({ dev, operator, onLock }: { dev: DeviceInfo; operator: Operator; onLock: () => void }) {
  const qc = useQueryClient();
  const online = useReachable();
  const menuQ = useQuery({ queryKey: ['pos-menu'], queryFn: () => loadMenu(dev.device.id), staleTime: 60_000, networkMode: 'always' });
  // back online: prices, sold-out flags and promotions may have changed while the live updates could not arrive
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && (!wasOnline.current || menuQ.data?.cached)) qc.invalidateQueries({ queryKey: ['pos-menu'] });
    wasOnline.current = online;
  }, [online, menuQ.data?.cached, qc]);
  if (menuQ.isLoading) return <div className="pos grid place-items-center"><p className="muted">Memuat menu…</p></div>;
  if (menuQ.error || !menuQ.data)
    return (
      <div className="pos grid place-items-center">
        <div className="empty">
          <AlertTriangle size={32} {...IC} />
          <b>Menu gagal dimuat</b>
          <span>{menuQ.error instanceof Error ? menuQ.error.message : ''}</span>
          <button className="btn" onClick={() => menuQ.refetch()}>Coba lagi</button>
        </div>
      </div>
    );
  return <Station menu={menuQ.data} dev={dev} operator={operator} onLock={onLock} refreshMenu={() => qc.invalidateQueries({ queryKey: ['pos-menu'] })} />;
}

function Station({ menu, dev, operator, onLock, refreshMenu }: { menu: PosMenu; dev: DeviceInfo; operator: Operator; onLock: () => void; refreshMenu: () => void }) {
  const [cart, setCartState] = useState<Cart>(() => emptyCart());
  const [held, setHeld] = useState<Cart[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [sheet, setSheet] = useState(false);
  const online = useReachable();
  const [approval, setApproval] = useState<PosX['approval']>(null);
  const [view, setView] = useState<'menu' | 'floor'>('menu');
  const [tableSel, setTableSel] = useState<string | null>(null);
  const qc = useQueryClient();

  // other devices' changes arrive as hints; refetch what this screen shows
  useLive(dev.outlet.id, (e) => {
    if (e.topic === 'catalog' || e.topic === '*') refreshMenu();
    if (e.topic === 'selforder' || e.topic === '*') {
      qc.invalidateQueries({ queryKey: ['pos-selforders'] });
      if (e.event === 'new') {
        chime();
        toast('Pesanan QR baru masuk', { description: 'Pelanggan akan membayar di kasir.', action: { label: 'Lihat', onClick: () => setModal({ k: 'selforders' }) } });
      }
    }
    if (e.topic === 'orders' || e.topic === 'floor' || e.topic === '*') {
      qc.invalidateQueries({ queryKey: ['floor'] });
      qc.invalidateQueries({ queryKey: ['table-session'] });
      qc.invalidateQueries({ queryKey: ['pos-orders-open'] });
      qc.invalidateQueries({ queryKey: ['pos-selforders'] });
    }
  });

  // carts survive a reload of the tablet: stored per device
  useEffect(() => {
    const s = loadStash(dev.device.id);
    if (s) {
      setCartState(s.current);
      setHeld(s.held);
    }
    setLoaded(true);
  }, [dev.device.id]);
  useEffect(() => {
    if (loaded) saveStash(dev.device.id, { current: cart, held });
  }, [cart, held, loaded, dev.device.id]);

  // the table floor reads open bills from the server: back to the menu when the connection goes
  useEffect(() => {
    if (!online && view === 'floor') setView('menu');
  }, [online, view]);

  const productById = useMemo(() => new Map(menu.products.map((p) => [p.id, p])), [menu.products]);
  // time-boxed promotions (happy hour) start and stop while a cart is open: re-price every minute
  const minute = Math.floor(useNow(20_000) / 60_000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const priced = useMemo(() => priceCart(cart, menu), [cart, menu, minute]);
  const mutate = useCallback((f: (c: Cart) => Cart) => setCartState((c) => f(edited(c))), []);

  const requireApproval = useCallback((reason: string) => new Promise<Approver>((resolve, reject) => setApproval({ reason, resolve, reject })), []);

  const x: PosX = {
    menu,
    dev,
    operator,
    cart,
    held,
    priced,
    sel,
    setSel,
    modal,
    setModal,
    sheet,
    setSheet,
    online,
    refreshMenu,
    add: (p) => {
      if (!p.isAvailable) return;
      if (p.groups.length) return setModal({ k: 'mods', productId: p.id });
      x.commitMods(p, [], 1);
    },
    commitMods: (p, optionIds, qty, edit) => {
      const nl = lineFor(p, optionIds, qty);
      mutate((c) => {
        if (edit) return { ...c, lines: c.lines.map((l) => (l.id === edit.id ? { ...nl, id: l.id, qty: l.qty, discount: l.discount, note: l.note } : l)) };
        const ex = c.lines.find((l) => sameLine(l, nl));
        if (ex) {
          setSel(ex.id);
          return { ...c, lines: c.lines.map((l) => (l === ex ? { ...l, qty: Math.min(999, l.qty + qty) } : l)) };
        }
        setSel(nl.id);
        return { ...c, lines: [...c.lines, nl] };
      });
      setModal(null);
    },
    qty: (id, q) => mutate((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, qty: Math.max(1, Math.min(999, q)) } : l)) })),
    remove: (id) => {
      mutate((c) => ({ ...c, lines: c.lines.filter((l) => l.id !== id) }));
      setSel(null);
    },
    lineDiscount: (id, d) => mutate((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, discount: d } : l)) })),
    note: (id, n) => mutate((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, note: n.slice(0, 200) } : l)) })),
    setCart: (patch) => mutate((c) => ({ ...c, ...patch })),
    orderDiscount: (d) => mutate((c) => ({ ...c, discount: d })),
    clear: () => {
      setCartState(emptyCart(cart.type));
      setSel(null);
    },
    hold: () => {
      if (!cart.lines.length) return;
      setHeld((h) => [...h, { ...cart, heldAt: Date.now() }]);
      setCartState(emptyCart(cart.type));
      setSel(null);
      setSheet(false);
      toast(`${cart.label} ditahan. Lanjutkan dari menu Tahan.`);
    },
    resume: (ref) => {
      const h = held.find((c) => c.clientRef === ref);
      if (!h) return;
      setHeld((list) => [...list.filter((c) => c.clientRef !== ref), ...(cart.lines.length ? [{ ...cart, heldAt: Date.now() }] : [])]);
      setCartState({ ...h, heldAt: undefined });
      setSel(null);
      setModal(null);
      if (cart.lines.length) toast(`${cart.label} ditahan otomatis.`);
    },
    submitCart: async () => {
      if (cart.orderId) return api.get<OrderDetail>(`/orders/${cart.orderId}`);
      if (!priced.ok) throw new Error(priced.message);
      const body = {
        clientRef: cart.clientRef,
        type: cart.type,
        tableLabel: cart.type === 'dine_in' ? cart.tableLabel || null : null,
        ...(cart.tableSessionId ? { tableSessionId: cart.tableSessionId } : {}),
        customerName: cart.customerName || null,
        lines: cart.lines.map((l) => ({ productId: l.productId, qty: l.qty, optionIds: l.optionIds, note: l.note || null, discount: l.discount })),
        discount: cart.discount,
        expectedTotal: priced.r.total,
        ...(cart.member ? { customerId: cart.member.id } : {}),
        ...(cart.voucher ? { voucherCode: cart.voucher.code } : {}),
        ...(cart.member && cart.rewardId ? { rewardId: cart.rewardId } : {}),
      };
      if (priced.voucherIssue) throw new Error(priced.voucherIssue);
      let approver: Approver | undefined;
      for (;;) {
        try {
          const o = await api.post<OrderDetail>('/orders', approver ? { ...body, approver } : body);
          setCartState((c) => (c.clientRef === body.clientRef ? { ...c, orderId: o.id } : c));
          return o;
        } catch (e) {
          if (e instanceof ApiError && (e.code === 'APPROVAL_REQUIRED' || (e.code === 'APPROVAL_DENIED' && approver))) {
            if (e.code === 'APPROVAL_DENIED') toast.error(e.message);
            approver = await requireApproval('Diskon manual butuh persetujuan manager');
            continue;
          }
          if (e instanceof ApiError && (e.code === 'TOTAL_MISMATCH' || e.code === 'PRODUCT_SOLD_OUT' || e.code === 'PRODUCT_NOT_SOLD_HERE')) refreshMenu();
          // a voucher used up or a reward no longer affordable since it was picked: take it off, the cashier sees why
          if (e instanceof ApiError && /^VOUCHER_/.test(e.code ?? '')) setCartState((c) => (c.clientRef === body.clientRef ? { ...c, voucher: null } : c));
          if (e instanceof ApiError && (e.code === 'POINTS_INSUFFICIENT' || e.code === 'REWARD_NOT_APPLICABLE')) setCartState((c) => (c.clientRef === body.clientRef ? { ...c, rewardId: null } : c));
          throw e;
        }
      }
    },
    finishCart: () => {
      setCartState(emptyCart(cart.type));
      setSel(null);
      setSheet(false);
    },
    requireApproval,
    approval,
    closeApproval: () => setApproval(null),
    view,
    setView,
    tableSel,
    setTableSel,
    startRound: ({ sessionId, label }) => {
      if (cart.lines.length && cart.tableSessionId !== sessionId) {
        setHeld((h) => [...h, { ...cart, heldAt: Date.now() }]);
        toast(`${cart.label} ditahan otomatis.`);
      }
      setCartState((c) => (c.lines.length && c.tableSessionId === sessionId ? c : { ...emptyCart('dine_in'), tableSessionId: sessionId, tableLabel: label, label: `Meja ${label}` }));
      setSel(null);
      setView('menu');
    },
    reorder: (o) => {
      const skipped: string[] = [];
      const lines = o.items.flatMap((i) => {
        const p = productById.get(i.productId);
        if (!p || !p.isAvailable) {
          skipped.push(i.name);
          return [];
        }
        return [{ ...lineFor(p, i.modifiers.map((m) => m.optionId), i.qty), note: i.note ?? '' }];
      });
      if (cart.lines.length) {
        setHeld((h) => [...h, { ...cart, heldAt: Date.now() }]);
        toast(`${cart.label} ditahan otomatis.`);
      }
      const type: OrderType = o.type === 'dine_in' ? 'dine_in' : 'takeaway';
      setCartState({ ...emptyCart(type), lines, customerName: o.customerName ?? '', tableLabel: o.tableLabel ?? '', label: o.customerName || `QR ${o.code}` });
      setSel(null);
      setModal(null);
      setView('menu');
      if (skipped.length) toast.warning(`Tidak dimuat karena habis atau tidak dijual: ${skipped.join(', ')}`);
      else toast.success('Pesanan dimuat ke keranjang. Harga dihitung ulang dengan menu saat ini.');
    },
    sendRound: async () => {
      const o = await x.submitCart();
      const label = cart.tableLabel;
      x.finishCart();
      qc.invalidateQueries({ queryKey: ['floor'] });
      qc.invalidateQueries({ queryKey: ['table-session'] });
      toast.success(`${o.number ? `#${String(o.number).padStart(4, '0')} ` : ''}masuk ke Meja ${label}${o.sentToKitchenAt ? ' dan dikirim ke dapur' : ''}`);
      setView('floor');
    },
  };

  // a barcode scanner aimed at the guest's phone opens that order straight away
  useScanWedge(!modal, (code) => setModal({ k: 'selforders', code }));

  // "/" focuses search when not typing; Esc closes the cart sheet
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key === '/' && !typing && !modal) {
        e.preventDefault();
        document.getElementById('pos-search')?.focus();
      }
      if (e.key === 'Escape' && sheet && !modal) setSheet(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, sheet]);

  void productById;
  return (
    <PosContext.Provider value={x}>
      <div className="pos">
        <div className={`A${view === 'floor' ? ' floor' : ''}`}>
          <AppRail onLock={onLock} />
          {view === 'floor' ? (
            <>
              <FloorPane />
              <TableInspector />
            </>
          ) : (
            <>
              <MenuPane />
              <OrderRail />
            </>
          )}
        </div>
        <Dialogs />
        <PosLook dev={dev} operator={operator} online={online} />
      </div>
    </PosContext.Provider>
  );
}

// ------------------------------------------------------------ app rail + station strip
function AppRail({ onLock }: { onLock: () => void }) {
  const x = usePos();
  const open = useQuery({
    queryKey: ['pos-orders-open'],
    queryFn: () => api.get<{ total: number }>('/pos/orders?pageSize=1&fulfillmentStatus=pending'),
    refetchInterval: 30_000,
  });
  const queue = useSelfOrderQueue();
  const sync = useSync();
  const initials = x.operator.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const off = !x.online;
  const needsNet = off ? { disabled: true, title: 'Butuh koneksi ke server' } : {};
  return (
    <nav className="apprail" aria-label="Navigasi kasir">
      {x.dev.tenant.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="lg" src={x.dev.tenant.logoUrl} alt={x.dev.tenant.name} style={{ background: '#fff', objectFit: 'contain', padding: 3 }} />
      ) : (
        <div className="lg" title="TENANT OS">TO</div>
      )}
      <button className="nav" aria-current={x.view === 'menu' ? 'page' : undefined} onClick={() => x.setView('menu')}><Monitor size={20} {...IC} />Kasir</button>
      <button className="nav" aria-current={x.view === 'floor' ? 'page' : undefined} onClick={() => x.setView('floor')} {...needsNet}><Armchair size={20} {...IC} />Meja</button>
      <button className="nav" onClick={() => x.setModal({ k: 'orders' })} {...needsNet} data-tour="pos-nav-orders">
        <ClipboardList size={20} {...IC} />Pesanan{open.data?.total ? <b className="num">{open.data.total}</b> : null}
      </button>
      {(x.menu.settings.selfOrderEnabled || !!queue.data?.items.length) && (
        <button className="nav" onClick={() => x.setModal({ k: 'selforders' })} aria-label={`Self-order, ${queue.data?.items.length ?? 0} menunggu bayar`} {...needsNet}>
          <QrCode size={20} {...IC} />Self-order{queue.data?.items.length ? <b className="num so-b">{queue.data.items.length}</b> : null}
        </button>
      )}
      <button className="nav" onClick={() => x.setModal({ k: 'held' })}>
        <Pause size={20} {...IC} />Tahan{x.held.length ? <b className="num">{x.held.length}</b> : null}
      </button>
      <button className="nav" onClick={() => x.setModal({ k: 'stock' })} {...needsNet}><PackageX size={20} {...IC} />Stok menu</button>
      {(off || sync.pending > 0 || sync.rejected > 0) && (
        <button className={`nav sync${sync.rejected ? ' bad' : ''}`} onClick={() => x.setModal({ k: 'sync' })} aria-label={`Sinkron: ${sync.pending} menunggu${sync.rejected ? `, ${sync.rejected} ditolak` : ''}`} data-testid="sync-nav">
          {sync.syncing ? <RefreshCw size={20} {...IC} className="spin" /> : off ? <CloudOff size={20} {...IC} /> : <CloudUpload size={20} {...IC} />}Sinkron
          {sync.pending + sync.rejected ? <b className="num">{sync.pending + sync.rejected}</b> : null}
        </button>
      )}
      <div className="sp" />
      {x.operator.permissions.includes('pos.drawer') && (
        <button className="nav" onClick={() => x.setModal({ k: 'drawer' })} {...needsNet} data-testid="drawer-nav" data-tour="pos-drawer"><Wallet size={20} {...IC} />Laci</button>
      )}
      <button className="nav" onClick={() => x.setModal({ k: 'hardware' })} data-testid="hw-nav" data-tour="pos-printer"><Printer size={20} {...IC} />Pengaturan</button>
      <button className="nav" onClick={onLock} aria-label="Kunci layar" data-tour="pos-lock"><Lock size={20} {...IC} />Kunci</button>
      <div className="op" title={x.operator.name}>{initials}</div>
    </nav>
  );
}

/** Connection and sync state in the station strip: green online, amber offline with the age of the menu copy. */
function NetChip() {
  const x = usePos();
  const sync = useSync();
  const age = x.menu.cached && x.menu.savedAt ? new Date(x.menu.savedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : null;
  if (x.online)
    return (
      <span style={{ color: 'var(--ok)' }} data-testid="net-chip">
        <Wifi size={16} {...IC} />Online{sync.pending ? ` · ${sync.pending} menunggu sinkron` : ''}
      </span>
    );
  return (
    <span style={{ color: 'var(--warn)' }} data-testid="net-chip" title={age ? `Menu & harga dari salinan pukul ${age}` : undefined}>
      <WifiOff size={16} {...IC} />Offline{sync.pending ? ` · ${sync.pending} tersimpan` : ''}
    </span>
  );
}

function MenuPane() {
  const x = usePos();
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const s = x.menu.settings;
  const list = x.menu.products.filter(
    (p) => (cat === 'all' || p.categoryId === cat) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()) || p.sku.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const cats = [{ id: 'all', name: 'Semua' }, ...x.menu.categories.filter((c) => x.menu.products.some((p) => p.categoryId === c.id))];
  const count = (id: string) => (id === 'all' ? x.menu.products.length : x.menu.products.filter((p) => p.categoryId === id).length);
  const rates = [s.serviceEnabled && s.serviceRateBp ? `Service ${pctLabel(s.serviceRateBp)}% (${s.serviceOrderTypes.map((t) => ORDER_TYPE_LABEL[t]).join(', ')})` : null, s.taxEnabled ? `${s.taxName} ${pctLabel(s.taxRateBp)}%` : null].filter(Boolean).join(' · ');
  return (
    <main data-tour="pos-menu">
      <div className="astrip">
        <h1 className="h">Kasir</h1>
        <div className="meta">
          <span><Store size={16} {...IC} />{x.dev.tenant.name} · {x.dev.outlet.name}</span>
          <span className="hide-md"><Monitor size={16} {...IC} />{x.dev.device.name}</span>
          <span><User size={16} {...IC} />{x.operator.name}</span>
          <NetChip />
        </div>
        <div className="right">
          <span className="dm" title={s.isDefault ? 'Tarif bawaan sistem; atur di Outlet → Pajak & service' : 'Diatur di Outlet → Pajak & service'}>
            {rates || 'Tanpa pajak & service'}{s.isDefault ? ' · default' : ''}
          </span>
        </div>
      </div>
      <div className="shelf">
        <div className="cats" role="group" aria-label="Kategori">
          {cats.map((c) => (
            <button key={c.id} aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>
              {c.name}<small className="num">{count(c.id)}</small>
            </button>
          ))}
        </div>
        <label className="search">
          <span className="sr">Cari menu</span>
          <Search size={18} {...IC} />
          <input id="pos-search" className="field" type="search" placeholder="Cari nama atau SKU" value={q} onChange={(e) => setQ(e.target.value)} />
          {!q && <kbd>/</kbd>}
        </label>
        <div className="seg vt" role="group" aria-label="Tampilan">
          <button aria-pressed={view === 'grid'} aria-label="Contact sheet" onClick={() => setView('grid')}><LayoutGrid size={16} {...IC} /></button>
          <button aria-pressed={view === 'list'} aria-label="Daftar" onClick={() => setView('list')}><List size={16} {...IC} /></button>
        </div>
      </div>
      <div className="menu">
        {!x.menu.products.length ? (
          <div className="empty" style={{ height: '100%' }}>
            <Coffee size={36} {...IC} />
            <div><b>Belum ada menu untuk outlet ini</b><div>Owner atau manager menambah menu di back-office: Katalog.</div></div>
          </div>
        ) : list.length ? (
          <>
            <div className="grouph"><span>{q ? `Hasil “${q}”` : cats.find((c) => c.id === cat)?.name}</span><span className="num">{list.length} menu</span></div>
            {view === 'grid' ? (
              <div className="sheet">{list.map((p) => <Tile key={p.id} p={p} />)}</div>
            ) : (
              <div className="rows">{list.map((p) => <Row key={p.id} p={p} />)}</div>
            )}
          </>
        ) : (
          <div className="empty">
            <Search size={32} {...IC} />
            <div><b>Tidak ada menu untuk “{q}”</b><div>Coba nama lain atau kode SKU.</div></div>
            <button className="btn sm" onClick={() => { setQ(''); setCat('all'); }}>Hapus pencarian</button>
          </div>
        )}
      </div>
      {x.cart.lines.length ? <MBar /> : null}
    </main>
  );
}

function catIcon(p: MenuProduct, menu: PosMenu) {
  const n = (menu.categories.find((c) => c.id === p.categoryId)?.name ?? p.name).toLowerCase();
  if (/kopi|coffee|espresso|latte/.test(n)) return Coffee;
  if (/pastry|roti|kue|cake|croissant/.test(n)) return Croissant;
  if (/makan|food|nasi|mie/.test(n)) return UtensilsCrossed;
  return CupSoda;
}

export function Art({ p, size = 'tile' }: { p: MenuProduct; size?: 'tile' | 'big' }) {
  const x = usePos();
  if (p.imageKey)
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="photo" style={{ objectFit: 'cover' }} src={mediaUrl(p.imageKey, size === 'tile')} alt="" loading="lazy" />;
  const I = catIcon(p, x.menu);
  return (
    <span className="photo" style={{ display: 'grid', placeItems: 'center', color: 'color-mix(in srgb, var(--ink2) 55%, transparent)' }} aria-hidden>
      <I size={size === 'tile' ? 40 : 56} strokeWidth={1.25} />
    </span>
  );
}

const inCart = (c: Cart, id: string) => c.lines.filter((l) => l.productId === id).reduce((a, l) => a + l.qty, 0);

function Tile({ p }: { p: MenuProduct }) {
  const x = usePos();
  const q = inCart(x.cart, p.id);
  return (
    <button className={`tile${p.isAvailable ? '' : ' out'}`} disabled={!p.isAvailable} aria-label={`${p.name}, ${rp(p.price)}${p.isAvailable ? '' : ', habis'}`} onClick={() => x.add(p)}>
      <div className="tph"><Art p={p} /></div>
      {!p.isAvailable && <span className="flag badge b-bad b-sq"><i />Habis</span>}
      {q ? <span className="qin num" aria-label={`${q} di pesanan`}>{q}</span> : null}
      <div className="tn">{p.name}</div>
      <div className="tm"><span>{p.sku}{p.groups.length ? ' · varian' : ''}</span><span className="tp num">{rp(p.price)}</span></div>
    </button>
  );
}

function Row({ p }: { p: MenuProduct }) {
  const x = usePos();
  const q = inCart(x.cart, p.id);
  return (
    <button className={`row${p.isAvailable ? '' : ' out'}`} disabled={!p.isAvailable} onClick={() => x.add(p)} aria-label={`${p.name}, ${rp(p.price)}${p.isAvailable ? '' : ', habis'}`}>
      <span className="th"><Art p={p} /></span>
      <span>
        <span className="rn">{p.name}</span>{q ? <> <span className="badge b-neu num">{q} di pesanan</span></> : null}
        <span className="rs" style={{ display: 'block' }}>{!p.isAvailable ? 'Habis' : p.groups.length ? p.groups.map((g) => g.name).join(', ') : 'Tanpa varian'}</span>
      </span>
      <span className="rs rsk">{p.sku}</span>
      <span className="rp num">{rp(p.price)}</span>
      {p.isAvailable ? <span className="add" aria-hidden>{p.groups.length ? <ChevronRight size={18} {...IC} /> : <Plus size={18} {...IC} />}</span> : <span />}
    </button>
  );
}

function MBar() {
  const x = usePos();
  return (
    <div className="mbar">
      <div className="mt">
        <small>{x.cart.lines.reduce((a, l) => a + l.qty, 0)} item · {ORDER_TYPE_LABEL[x.cart.type]}</small>
        <strong className="num">{x.priced.ok ? rp(x.priced.r.total) : '—'}</strong>
      </div>
      <button className="btn pri" onClick={() => x.setSheet(true)}>Lihat pesanan</button>
    </div>
  );
}

// ------------------------------------------------------------ order rail
const TYPES: [OrderType, string, typeof Armchair][] = [
  ['dine_in', 'Dine-in', Armchair],
  ['takeaway', 'Takeaway', ShoppingBag],
  ['delivery', 'Delivery', Bike],
  ['pickup', 'Pickup', Store],
];

function OrderRail() {
  const x = usePos();
  const c = x.cart;
  const count = c.lines.reduce((a, l) => a + l.qty, 0);
  return (
    <aside className={`rail${x.sheet ? ' open' : ''}`} aria-label="Pesanan aktif" data-tour="pos-cart">
      <div className="rhead">
        <div className="rtitle">
          <span className="no">{c.orderId ? 'Pesanan tersimpan' : 'Pesanan baru'}</span>
          <span className="badge b-warn b-sq"><i />Belum bayar</span>
          <button className="iconbtn close" aria-label="Tutup pesanan" onClick={() => x.setSheet(false)}><ChevronDown size={18} {...IC} /></button>
        </div>
        {c.tableSessionId ? null : (
          <div className="seg" role="group" aria-label="Tipe pesanan">
            {TYPES.map(([k, l, I]) => (
              <button key={k} aria-pressed={c.type === k} onClick={() => x.setCart({ type: k })}><I size={16} {...IC} />{l}</button>
            ))}
          </div>
        )}
        <div className="ctx">
          {c.tableSessionId ? (
            <span className="tablechip">
              <Armchair size={16} {...IC} />Meja {c.tableLabel}
              <button onClick={() => x.setCart({ tableSessionId: null, label: c.label.startsWith('Meja') ? 'Baru' : c.label })} aria-label="Lepas dari meja"><X size={14} {...IC} /></button>
            </span>
          ) : c.type === 'dine_in' ? (
            <input className="field" aria-label="Meja" placeholder="No. meja" maxLength={20} value={c.tableLabel} onChange={(e) => x.setCart({ tableLabel: e.target.value })} />
          ) : (
            <select className="field" aria-label="Sumber" disabled><option>{c.type === 'delivery' ? 'Kurir / platform' : c.type === 'pickup' ? 'Ambil di counter' : 'Bawa pulang'}</option></select>
          )}
          <input className="field" aria-label="Nama pelanggan" placeholder="Nama pelanggan" maxLength={80} value={c.customerName} onChange={(e) => x.setCart({ customerName: e.target.value })} />
        </div>
        <MemberBar />
      </div>
      {!x.online && (
        <div className="offl" role="status" data-testid="offline-banner">
          <CloudOff size={14} {...IC} />
          <span>
            <b>Offline.</b> Tunai tetap bisa: transaksi disimpan di perangkat dan dikirim otomatis saat online. QRIS, member, voucher, meja dan pesanan QR menunggu koneksi.
          </span>
        </div>
      )}
      <div className="lines">
        {c.lines.length ? c.lines.map((l, i) => <LineRow key={l.id} l={l} i={i} />) : (
          <div className="empty" style={{ height: '100%' }}>
            <Receipt size={36} {...IC} />
            <div><b>Pesanan masih kosong</b><div>Pilih menu di kiri. Item dengan varian membuka pilihan.</div></div>
          </div>
        )}
      </div>
      <div className="settle">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <OrderDiscount />
          <ClearCart />
        </div>
        <Ledger />
        <div className="total"><span>Total</span><strong className="num" aria-live="polite" data-testid="cart-total">{x.priced.ok ? rp(x.priced.r.total) : 'Rp0'}</strong></div>
        {!x.priced.ok && c.lines.length ? <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{x.priced.message}</div> : null}
        {x.priced.ok && x.priced.voucherIssue ? <div className="err" role="alert"><AlertTriangle size={14} {...IC} />{x.priced.voucherIssue}</div> : null}
        {!x.online && c.lines.length && offlineIssue(c, x.menu, x.operator.permissions) ? <div className="err" role="alert"><CloudOff size={14} {...IC} />{offlineIssue(c, x.menu, x.operator.permissions)}</div> : null}
        {c.tableSessionId ? (
          <>
            <div className="acts" style={{ gridTemplateColumns: 'auto auto minmax(0,1fr)' }}>
              <button className="btn" disabled={!c.lines.length} onClick={x.hold}><Pause size={16} {...IC} />Tahan</button>
              <button className="btn" disabled={!c.lines.length || !x.priced.ok || !!x.priced.voucherIssue || !x.online} title={x.online ? undefined : 'Tagihan meja butuh koneksi'} onClick={() => x.setModal({ k: 'pay', target: 'cart' })}>Bayar</button>
              <SendRound disabled={!c.lines.length || !x.priced.ok || !!x.priced.voucherIssue || !x.online} />
            </div>
            {x.menu.settings.kitchenTrigger === 'on_paid' ? <small className="muted" style={{ fontSize: 12 }}>Aturan outlet: dapur menerima pesanan setelah dibayar.</small> : null}
          </>
        ) : (
          <div className="acts">
            <button className="btn" disabled={!c.lines.length} onClick={x.hold}><Pause size={16} {...IC} />Tahan</button>
            <button className="btn pri" data-tour="pos-pay" disabled={!c.lines.length || !x.priced.ok || !!x.priced.voucherIssue || (!x.online && !!offlineIssue(c, x.menu, x.operator.permissions))} onClick={() => x.setModal({ k: 'pay', target: 'cart' })}>
              Bayar {x.priced.ok && count ? rp(x.priced.r.total) : ''}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

function LineRow({ l, i }: { l: CartLine; i: number }) {
  const x = usePos();
  const sel = x.sel === l.id;
  const priced = x.priced.ok ? x.priced.r.lines[i] : null;
  const d = priced?.itemDiscount ?? 0;
  return (
    <div className={`ln${sel ? ' sel' : ''}`}>
      <button className="lnb" aria-expanded={sel} onClick={() => x.setSel(sel ? null : l.id)}>
        <span className="lnq num">{l.qty}×</span>
        <span>
          <span className="lnn">{l.name}</span>
          {l.modText && <span className="lnm" style={{ display: 'block' }}>{l.modText}</span>}
          {l.note && <span className="lnm" style={{ display: 'block' }}>“{l.note}”</span>}
          {l.discount && <span className="lnd" style={{ display: 'block' }}>Diskon {discountLabel(l.discount)}{d ? ` · −${rp(d)}` : ''}</span>}
        </span>
        <span className="lnp num">
          {rp(lineGross(l) - d)}
          {d ? <s>{rp(lineGross(l))}</s> : null}
          <span className="lnm" style={{ display: 'block' }}>{l.qty > 1 ? `@${rp(l.unitPrice)}` : ''}</span>
        </span>
      </button>
      {sel && <LineEditor l={l} />}
    </div>
  );
}

function LineEditor({ l }: { l: CartLine }) {
  const x = usePos();
  const p = x.menu.products.find((q) => q.id === l.productId);
  const [dOpen, setD] = useState(!!l.discount);
  return (
    <div className="led">
      <div className="ledrow">
        <div className="qty" role="group" aria-label={`Jumlah ${l.name}`}>
          <button aria-label="Kurangi" disabled={l.qty <= 1} onClick={() => x.qty(l.id, l.qty - 1)}><Minus size={18} {...IC} /></button>
          <output className="num" aria-live="polite">{l.qty}</output>
          <button aria-label="Tambah" disabled={l.qty >= 999} onClick={() => x.qty(l.id, l.qty + 1)}><Plus size={18} {...IC} /></button>
        </div>
        {p?.groups.length ? <button className="btn sm" onClick={() => x.setModal({ k: 'mods', productId: p.id, edit: l })}><Pencil size={16} {...IC} />Ubah varian</button> : null}
        <button className="btn sm" aria-expanded={dOpen} onClick={() => setD(!dOpen)}><Tag size={16} {...IC} />Diskon item</button>
        <button className="btn sm danger" style={{ marginLeft: 'auto' }} onClick={() => x.remove(l.id)}><Trash2 size={16} {...IC} />Hapus item</button>
      </div>
      {dOpen && (
        <DiscountEditor
          label="Diskon item"
          cur={l.discount}
          max={lineGross(l)}
          onApply={(d) => x.lineDiscount(l.id, d)}
          onClear={() => { x.lineDiscount(l.id, null); setD(false); }}
        />
      )}
      <input className="field" style={{ height: 40, fontSize: 14 }} aria-label="Catatan item" placeholder="Catatan untuk dapur/bar (opsional)" value={l.note} maxLength={200} onChange={(e) => x.note(l.id, e.target.value)} />
    </div>
  );
}

function Ledger() {
  const x = usePos();
  const s = x.menu.settings;
  if (!x.priced.ok) return null;
  const r = x.priced.r;
  return (
    <div className="ledger">
      <div><span className="lk">Subtotal ({r.itemCount} item)</span><span className="num">{rp(r.gross)}</span></div>
      {r.itemDiscount ? <div className="neg"><span>Diskon item</span><span className="num">−{rp(r.itemDiscount)}</span></div> : null}
      <PromoLedger />
      {r.orderDiscount ? <div className="neg"><span>Diskon order {x.cart.discount?.type === 'percent' ? `${x.cart.discount.value}%` : ''}</span><span className="num">−{rp(r.orderDiscount)}</span></div> : null}
      {r.applied.serviceRateBp ? <div><span className="lk">Service {pctLabel(r.applied.serviceRateBp)}%</span><span className="num">{rp(r.service)}</span></div> : null}
      {s.taxEnabled ? <div><span className="lk">{s.taxName} {pctLabel(s.taxRateBp)}%</span><span className="num">{rp(r.tax)}</span></div> : null}
    </div>
  );
}

function OrderDiscount() {
  const x = usePos();
  const [open, setOpen] = useState(false);
  const base = x.priced.ok ? x.priced.r.subtotal : 0;
  if (open)
    return (
      <div style={{ flex: 1 }}>
        <DiscountEditor
          label="Diskon seluruh order"
          cur={x.cart.discount}
          max={base}
          onApply={(d: Discount) => { x.orderDiscount(d); setOpen(false); }}
          onClear={() => { x.orderDiscount(null); setOpen(false); }}
        />
      </div>
    );
  return (
    <button className="linkbtn" disabled={!x.cart.lines.length} onClick={() => setOpen(true)}>
      <Tag size={16} {...IC} />{x.cart.discount ? `Ubah diskon order (${discountLabel(x.cart.discount)})` : 'Diskon order'}
    </button>
  );
}

function ClearCart() {
  const x = usePos();
  const [ask, setAsk] = useState(false);
  if (!x.cart.lines.length) return null;
  return ask ? (
    <div className="confirm" role="alertdialog" aria-label="Kosongkan pesanan">
      <span>Kosongkan {x.cart.lines.reduce((a, l) => a + l.qty, 0)} item?</span>
      <button className="btn sm danger" onClick={() => { x.clear(); setAsk(false); }}>Ya, kosongkan</button>
      <button className="btn sm" onClick={() => setAsk(false)}>Batal</button>
    </div>
  ) : (
    <button className="linkbtn clr" style={{ color: 'var(--ink2)' }} onClick={() => setAsk(true)}><Trash2 size={16} {...IC} />Kosongkan</button>
  );
}

function SendRound({ disabled }: { disabled: boolean }) {
  const x = usePos();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn pri"
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await x.sendRound();
        } catch (e) {
          if (!(e instanceof Error && e.message === 'cancelled')) toast.error(e instanceof Error ? e.message : 'Gagal mengirim pesanan');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Send size={16} {...IC} />{x.menu.settings.kitchenTrigger === 'on_paid' ? 'Simpan ke meja' : 'Kirim ke dapur'}
    </button>
  );
}

/** The signed-in operator's own look on the shared till (or the business colour), and their first-time tour. */
function PosLook({ dev, operator, online }: { dev: DeviceInfo; operator: Operator; online: boolean }) {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), enabled: false, networkMode: 'always' });
  const mine = me.data?.tenant?.membershipId === operator.membershipId ? me.data : undefined;
  useLook(mine?.user.preferences?.appearance, dev.tenant.brandColor, true);
  const tour = useTour('pos', mine, online);
  return tour.open ? <Tour steps={posTourSteps(operator.name)} onFinish={tour.finish} /> : null;
}
