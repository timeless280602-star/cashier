'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CASH_MOVEMENT_LABEL } from '@tenant-os/contracts';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Banknote, Calculator, GraduationCap, Inbox, Lock, Palette, Printer, Receipt, Unplug, Usb } from 'lucide-react';
import { AppearancePanel } from '@/components/appearance-panel';
import { replayTour } from '@/components/tour';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type Me } from '@/lib/api';
import { useSync } from '@/lib/offline/outbox';
import { connect, connectedLabel, disconnect, kickDrawer, printLines, saveHw, supports, testLines, TRANSPORT_LABEL, useHw, type Transport } from '@/lib/printer';
import { newKey, rp } from '@/lib/sales';
import type { SlipLine } from '@tenant-os/domain';
import { usePos, type Approver, type PosX } from './context';
import { Modal } from './dialogs';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Terjadi kesalahan');
const num = (s: string) => parseInt(s.replace(/\D/g, '') || '0', 10);
const time = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

/** Runs a request; when the server asks for a manager, asks for a PIN and tries again. */
export async function withApproval<T>(x: PosX, why: string, run: (a?: Approver) => Promise<T>): Promise<T | null> {
  let approver: Approver | undefined;
  for (;;) {
    try {
      return await run(approver);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'APPROVAL_REQUIRED' || (e.code === 'APPROVAL_DENIED' && approver))) {
        if (e.code === 'APPROVAL_DENIED') toast.error(e.message);
        try {
          approver = await x.requireApproval(why);
          continue;
        } catch {
          return null;
        }
      }
      throw e;
    }
  }
}

// ------------------------------------------------------------ printer settings
export function HardwareModal() {
  const x = usePos();
  const [tab, setTab] = useState<'printer' | 'look'>('printer');
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), enabled: false, networkMode: 'always' });
  const mine = me.data?.tenant?.membershipId === x.operator.membershipId ? me.data : undefined;
  if (tab === 'look')
    return (
      <Modal title="Pengaturan kasir" onClose={() => x.setModal(null)}>
        <div className="hw">
          <Tabs tab={tab} setTab={setTab} />
          {mine && x.online ? (
            <AppearancePanel initial={mine.user.preferences?.appearance} brand={x.dev.tenant.brandColor} logoUrl={x.dev.tenant.logoUrl} onDone={() => x.setModal(null)} />
          ) : (
            <p className="muted hw-p">Tampilan pribadi bisa diubah saat kasir online.</p>
          )}
          <button className="btn" onClick={() => { x.setModal(null); replayTour('pos'); }} data-testid="pos-tour-replay"><GraduationCap size={16} {...IC} />Ulangi tutorial kasir</button>
        </div>
      </Modal>
    );
  return <PrinterSettings tab={tab} setTab={setTab} />;
}

function Tabs({ tab, setTab }: { tab: 'printer' | 'look'; setTab: (t: 'printer' | 'look') => void }) {
  return (
    <div className="seg" role="tablist" aria-label="Pengaturan">
      <button role="tab" aria-selected={tab === 'printer'} aria-pressed={tab === 'printer'} onClick={() => setTab('printer')}><Printer size={15} {...IC} />Printer & laci</button>
      <button role="tab" aria-selected={tab === 'look'} aria-pressed={tab === 'look'} onClick={() => setTab('look')} data-testid="pos-look-tab"><Palette size={15} {...IC} />Tampilan & tutorial</button>
    </div>
  );
}

function PrinterSettings({ tab, setTab }: { tab: 'printer' | 'look'; setTab: (t: 'printer' | 'look') => void }) {
  const x = usePos();
  const hw = useHw();
  const [busy, setBusy] = useState('');
  const [, tick] = useState(0);
  const linked = connectedLabel();
  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await f();
    } catch (e) {
      if ((e as Error)?.name !== 'NotFoundError') toast.error(errMsg(e)); // NotFoundError: picker cancelled
    } finally {
      setBusy('');
      tick((n) => n + 1);
    }
  };
  const transports: Transport[] = ['browser', 'usb', 'serial', 'bluetooth'];
  return (
    <Modal
      title="Pengaturan kasir"
      onClose={() => x.setModal(null)}
      foot={
        <>
          <button className="btn" disabled={!!busy} onClick={() => run('test', async () => { if (!(await printLines(testLines(hw)))) window.print(); toast.success('Tes dikirim ke printer'); })} data-testid="hw-test">
            <Printer size={16} {...IC} />Tes cetak
          </button>
          <span style={{ flex: 1 }} />
          <button className="btn pri" data-af onClick={() => x.setModal(null)}>Selesai</button>
        </>
      }
    >
      <div className="hw">
        <Tabs tab={tab} setTab={setTab} />
        <fieldset>
          <legend>Jalur printer</legend>
          <div className="hw-tr" role="radiogroup">
            {transports.map((t) => (
              <button key={t} role="radio" aria-checked={hw.transport === t} disabled={!supports(t)} title={supports(t) ? undefined : 'Tidak didukung browser ini (pakai Chrome/Edge)'} onClick={() => saveHw({ transport: t, label: undefined })} data-testid={`hw-${t}`}>
                {t === 'usb' ? <Usb size={18} {...IC} /> : t === 'browser' ? <Printer size={18} {...IC} /> : t === 'serial' ? <Unplug size={18} {...IC} /> : <Receipt size={18} {...IC} />}
                <b>{TRANSPORT_LABEL[t]}</b>
              </button>
            ))}
          </div>
          {hw.transport === 'browser' ? (
            <p className="muted hw-p">Struk dicetak lewat dialog cetak sistem (printer yang terpasang drivernya di perangkat ini). Laci kas tidak bisa dibuka otomatis lewat jalur ini.</p>
          ) : (
            <div className="hw-row">
              <span className="hw-st" data-testid="hw-status">{linked ? <><i className="ok" />Tersambung: {linked}</> : hw.label ? <><i />Terakhir: {hw.label} (tersambung saat mencetak)</> : <><i />Belum ada printer dipilih</>}</span>
              <button className="btn" disabled={!!busy} onClick={() => run('pick', async () => { await disconnect(); await connect(true); toast.success('Printer tersambung'); })} data-testid="hw-pick">
                {busy === 'pick' ? 'Menyambung…' : 'Pilih printer'}
              </button>
            </div>
          )}
          {hw.transport === 'serial' && (
            <label className="hw-row">
              <span>Kecepatan (baud)</span>
              <select className="field" value={hw.baud} onChange={(e) => saveHw({ baud: Number(e.target.value) })} style={{ width: 140 }}>
                {[9600, 19200, 38400, 57600, 115200].map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
          )}
        </fieldset>
        <fieldset>
          <legend>Lebar kertas</legend>
          <div className="seg" role="group" aria-label="Lebar kertas">
            <button aria-pressed={hw.columns === 32} onClick={() => saveHw({ columns: 32 })}>58 mm · 32 kolom</button>
            <button aria-pressed={hw.columns === 48} onClick={() => saveHw({ columns: 48 })}>80 mm · 48 kolom</button>
          </div>
        </fieldset>
        <fieldset>
          <legend>Otomatis</legend>
          <Toggle on={hw.autoReceipt} set={(v) => saveHw({ autoReceipt: v })} label="Cetak struk setelah pembayaran" />
          <Toggle on={hw.autoKitchen} set={(v) => saveHw({ autoKitchen: v })} label="Cetak tiket dapur setelah pembayaran" hint="Untuk outlet tanpa layar dapur." />
          <Toggle on={hw.kickOnCash} set={(v) => saveHw({ kickOnCash: v })} label="Buka laci saat bayar tunai" hint="Laci tersambung ke printer (kabel RJ11)." disabled={hw.transport === 'browser'} />
        </fieldset>
        {x.operator.permissions.includes('pos.drawer') && hw.transport !== 'browser' && (
          <p className="muted hw-p">Membuka laci tanpa transaksi ada di menu <b>Laci</b> dan tercatat di audit.</p>
        )}
      </div>
    </Modal>
  );
}

function Toggle({ on, set, label, hint, disabled }: { on: boolean; set: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className="hw-tg">
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={on && !disabled} disabled={disabled} onChange={(e) => set(e.target.checked)} />
    </label>
  );
}

// ------------------------------------------------------------ drawer
interface Movement { id: string; kind: keyof typeof CASH_MOVEMENT_LABEL; amount: number; reason: string; createdAt: string; createdByName: string | null; approvedByName: string | null }
export interface DrawerSession {
  id: string;
  status: 'open' | 'closed';
  device: { id: string; name: string };
  outlet: { id: string; name: string; code: string } | null;
  openingFloat: number;
  openedAt: string;
  openedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  expectedCash: number;
  countedCash: number | null;
  variance: number | null;
  closeNote: string | null;
  breakdown: { cashSales: number; cashPayments: number; cashRefunds: number; refunds: number; floatIn: number; drops: number; expenses: number };
  movements: Movement[];
}
const DENOMS = [100000, 50000, 20000, 10000, 5000, 2000, 1000];

export function drawerLines(s: DrawerSession, tenant: string): SlipLine[] {
  const L: SlipLine[] = [
    { t: 'text', text: tenant, align: 'center', bold: true },
    { t: 'text', text: `Laporan laci - ${s.device.name}`, align: 'center' },
    { t: 'hr' },
    { t: 'row', left: 'Dibuka', right: `${new Date(s.openedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })} ${s.openedBy ?? ''}` },
  ];
  if (s.closedAt) L.push({ t: 'row', left: 'Ditutup', right: `${new Date(s.closedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })} ${s.closedBy ?? ''}` });
  L.push(
    { t: 'hr' },
    { t: 'row', left: 'Modal awal', right: rp(s.openingFloat) },
    { t: 'row', left: `Penjualan tunai (${s.breakdown.cashPayments})`, right: rp(s.breakdown.cashSales) },
    { t: 'row', left: 'Refund tunai', right: `-${rp(s.breakdown.cashRefunds)}` },
    { t: 'row', left: 'Tambah kembalian', right: rp(s.breakdown.floatIn) },
    { t: 'row', left: 'Setor', right: `-${rp(s.breakdown.drops)}` },
    { t: 'row', left: 'Keperluan', right: `-${rp(s.breakdown.expenses)}` },
    { t: 'row', left: 'Seharusnya', right: rp(s.expectedCash), bold: true },
  );
  if (s.countedCash !== null) L.push({ t: 'row', left: 'Dihitung', right: rp(s.countedCash), bold: true }, { t: 'row', left: 'Selisih', right: rp(s.variance ?? 0), bold: true });
  if (s.closeNote) L.push({ t: 'text', text: `Catatan: ${s.closeNote}` });
  L.push({ t: 'hr' });
  for (const m of s.movements) L.push({ t: 'row', left: `${time(m.createdAt)} ${CASH_MOVEMENT_LABEL[m.kind]}`, right: m.kind === 'no_sale' ? '-' : rp(m.amount) }, { t: 'text', text: `  ${m.reason}` });
  return L;
}

export function DrawerModal() {
  const x = usePos();
  const qc = useQueryClient();
  const sync = useSync();
  const q = useQuery({ queryKey: ['pos-drawer'], queryFn: () => api.get<{ open: DrawerSession | null; last: DrawerSession | null }>('/pos/drawer'), enabled: x.online });
  const [tab, setTab] = useState<'move' | 'nosale' | 'close'>('move');
  const [closed, setClosed] = useState<DrawerSession | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['pos-drawer'] });
  const open = q.data?.open ?? null;
  const done = closed ?? null;

  const print = async (s: DrawerSession) => {
    try {
      if (!(await printLines(drawerLines(s, x.dev.tenant.name)))) toast.message('Printer jalur browser: laporan laci tersedia di back-office (Keuangan → Laci kas).');
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  let body: React.ReactNode;
  if (!x.online) body = <div className="empty"><AlertTriangle size={28} {...IC} /><b>Butuh koneksi</b><span>Sesi laci dicatat di server. Penjualan tunai offline tetap bisa jalan; hitung laci setelah online.</span></div>;
  else if (q.isLoading) body = <div className="empty">Memuat…</div>;
  else if (q.error) body = <div className="empty">{errMsg(q.error)}</div>;
  else if (done) body = <Closed s={done} onPrint={() => print(done)} />;
  else if (!open) body = <OpenForm last={q.data?.last ?? null} onDone={refresh} />;
  else
    body = (
      <div className="drw">
        <Summary s={open} />
        <div className="seg drw-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'move'} aria-pressed={tab === 'move'} onClick={() => setTab('move')}><Banknote size={16} {...IC} />Kas masuk/keluar</button>
          <button role="tab" aria-selected={tab === 'nosale'} aria-pressed={tab === 'nosale'} onClick={() => setTab('nosale')}><Inbox size={16} {...IC} />Buka laci</button>
          <button role="tab" aria-selected={tab === 'close'} aria-pressed={tab === 'close'} onClick={() => setTab('close')} data-testid="drawer-tab-close"><Calculator size={16} {...IC} />Hitung & tutup</button>
        </div>
        {tab === 'move' && <MoveForm onDone={refresh} />}
        {tab === 'nosale' && <NoSaleForm onDone={refresh} />}
        {tab === 'close' && <CloseForm s={open} pending={sync.pending} onClosed={(s) => { setClosed(s); refresh(); void print(s); }} />}
        {open.movements.length > 0 && (
          <ul className="drw-mv" aria-label="Riwayat laci">
            {[...open.movements].reverse().map((m) => (
              <li key={m.id}>
                <span className="num">{time(m.createdAt)}</span>
                <span><b>{CASH_MOVEMENT_LABEL[m.kind]}</b><small>{m.reason} · {m.createdByName}{m.approvedByName ? ` · disetujui ${m.approvedByName}` : ''}</small></span>
                <span className="num">{m.kind === 'no_sale' ? '—' : `${m.kind === 'float_in' ? '+' : '−'}${rp(m.amount)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  return (
    <Modal wide title={done ? 'Laci ditutup' : open ? `Laci kas · dibuka ${time(open.openedAt)}` : 'Laci kas'} onClose={() => x.setModal(null)}>
      {body}
    </Modal>
  );
}

function Summary({ s }: { s: DrawerSession }) {
  const b = s.breakdown;
  return (
    <div className="drw-sum">
      <div className="drw-big"><small>Seharusnya ada di laci</small><b className="num" data-testid="drawer-expected">{rp(s.expectedCash)}</b><small>{s.openedBy ? `Dibuka ${s.openedBy}` : ''}</small></div>
      <div className="ledger" style={{ fontSize: 14 }}>
        <div><span className="lk">Modal awal</span><span className="num">{rp(s.openingFloat)}</span></div>
        <div><span className="lk">Penjualan tunai ({b.cashPayments})</span><span className="num">+{rp(b.cashSales)}</span></div>
        {b.cashRefunds > 0 && <div className="neg"><span>Refund tunai ({b.refunds})</span><span className="num">−{rp(b.cashRefunds)}</span></div>}
        {b.floatIn > 0 && <div><span className="lk">Tambah kembalian</span><span className="num">+{rp(b.floatIn)}</span></div>}
        {b.drops > 0 && <div className="neg"><span>Setor ke brankas/bank</span><span className="num">−{rp(b.drops)}</span></div>}
        {b.expenses > 0 && <div className="neg"><span>Keperluan dari laci</span><span className="num">−{rp(b.expenses)}</span></div>}
      </div>
    </div>
  );
}

function OpenForm({ last, onDone }: { last: DrawerSession | null; onDone: () => void }) {
  const [v, setV] = useState(last?.countedCash ? String(Math.max(0, last.countedCash - (last.countedCash % 1000))) : '');
  const m = useMutation({
    mutationFn: () => api.post('/pos/drawer/open', { openingFloat: num(v) }),
    onSuccess: () => { toast.success('Sesi laci dibuka'); onDone(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <form className="drw drw-open" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <p className="notice"><Lock size={18} {...IC} /><span>Opsional. Kasir tetap bisa berjualan tanpa sesi laci. Buka sesi bila ingin mencocokkan uang di laci di akhir hari.</span></p>
      <label className="drw-f"><span>Modal awal (uang kembalian di laci)</span>
        <input className="field num" inputMode="numeric" data-af value={v ? Number(num(v)).toLocaleString('id-ID') : ''} placeholder="0" onChange={(e) => setV(e.target.value)} data-testid="drawer-float" />
      </label>
      <div className="drw-chips">{[100000, 200000, 300000, 500000].map((a) => <button type="button" key={a} className="btn" onClick={() => setV(String(a))}>{rp(a)}</button>)}</div>
      {last && <p className="muted" style={{ fontSize: 13 }}>Sesi terakhir ditutup {new Date(last.closedAt!).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })} oleh {last.closedBy}: dihitung {rp(last.countedCash ?? 0)}, selisih {rp(last.variance ?? 0)}.</p>}
      <button className="btn pri" disabled={m.isPending} data-testid="drawer-open">{m.isPending ? 'Membuka…' : 'Buka sesi laci'}</button>
    </form>
  );
}

function MoveForm({ onDone }: { onDone: () => void }) {
  const x = usePos();
  const [kind, setKind] = useState<'float_in' | 'drop' | 'expense'>('drop');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await withApproval(x, 'Uang keluar/masuk laci butuh persetujuan manager', (a) =>
        api.post('/pos/drawer/movements', { kind, amount: num(amount), reason, ...(a ? { approver: a } : {}) }, { 'Idempotency-Key': key }),
      );
      if (r) {
        toast.success(CASH_MOVEMENT_LABEL[kind] + ' tercatat');
        setAmount('');
        setReason('');
        setKey(newKey());
        onDone();
        if (kind !== 'float_in') void kickDrawer().catch(() => undefined);
      }
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="drw-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="seg" role="group" aria-label="Jenis">
        {(['drop', 'expense', 'float_in'] as const).map((k) => (
          <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {k === 'float_in' ? <ArrowDownToLine size={15} {...IC} /> : <ArrowUpFromLine size={15} {...IC} />}{k === 'drop' ? 'Setor' : k === 'expense' ? 'Keperluan' : 'Tambah kembalian'}
          </button>
        ))}
      </div>
      <div className="drw-two">
        <label className="drw-f"><span>Nominal</span><input className="field num" inputMode="numeric" value={amount ? num(amount).toLocaleString('id-ID') : ''} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></label>
        <label className="drw-f"><span>Alasan</span><input className="field" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={kind === 'expense' ? 'mis. beli es batu' : kind === 'drop' ? 'mis. setor siang ke brankas' : 'mis. tukar uang kecil'} maxLength={200} /></label>
      </div>
      <button className="btn dark" disabled={busy || !num(amount) || reason.trim().length < 3}>{busy ? 'Menyimpan…' : 'Catat'}</button>
      <small className="muted">Butuh izin kelola kas atau PIN manager. Keperluan tercatat sebagai beban di jurnal.</small>
    </form>
  );
}

function NoSaleForm({ onDone }: { onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/pos/drawer/movements', { kind: 'no_sale', amount: 0, reason }, { 'Idempotency-Key': newKey() });
      const kicked = await kickDrawer().catch((e) => { toast.error(errMsg(e)); return null; });
      toast.success(kicked ? 'Laci dibuka dan tercatat' : kicked === false ? 'Tercatat. Buka laci dengan kunci (printer jalur browser tidak bisa membuka laci).' : 'Tercatat');
      setReason('');
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="drw-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="drw-f"><span>Alasan membuka laci tanpa transaksi</span><input className="field" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="mis. tukar uang pecahan untuk pelanggan" maxLength={200} /></label>
      <button className="btn dark" disabled={busy || reason.trim().length < 3}><Inbox size={16} {...IC} />{busy ? 'Membuka…' : 'Buka laci'}</button>
      <small className="muted">Setiap pembukaan laci tercatat di audit dengan nama kasir.</small>
    </form>
  );
}

function CloseForm({ s, pending, onClosed }: { s: DrawerSession; pending: number; onClosed: (s: DrawerSession) => void }) {
  const x = usePos();
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [coins, setCoins] = useState('');
  const [total, setTotal] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const byDenoms = DENOMS.reduce((a, d) => a + d * num(counts[d] ?? ''), 0) + num(coins);
  const counted = total !== '' ? num(total) : byDenoms;
  const variance = counted - s.expectedCash;
  useEffect(() => { if (total !== '' && byDenoms > 0) setTotal(''); }, [byDenoms]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    setBusy(true);
    try {
      const r = await withApproval(x, 'Selisih kas butuh persetujuan manager', (a) =>
        api.post<DrawerSession>('/pos/drawer/close', { countedCash: counted, note: note.trim() || null, ...(a ? { approver: a } : {}) }),
      );
      if (r) onClosed(r);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="drw-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {pending > 0 && <p className="err" role="alert"><AlertTriangle size={14} {...IC} />{pending} transaksi offline belum terkirim, jadi tunainya belum masuk hitungan. Sinkronkan dulu.</p>}
      <div className="drw-denoms">
        {DENOMS.map((d) => (
          <label key={d}><span>{rp(d)}</span><input className="field num" inputMode="numeric" aria-label={`Lembar ${rp(d)}`} value={counts[d] ?? ''} onChange={(e) => setCounts({ ...counts, [d]: e.target.value.replace(/\D/g, '') })} placeholder="0" /></label>
        ))}
        <label><span>Koin (total)</span><input className="field num" inputMode="numeric" value={coins ? num(coins).toLocaleString('id-ID') : ''} onChange={(e) => setCoins(e.target.value)} placeholder="0" /></label>
      </div>
      <div className="drw-two">
        <label className="drw-f"><span>Total dihitung</span><input className="field num" inputMode="numeric" value={total !== '' ? num(total).toLocaleString('id-ID') : counted ? counted.toLocaleString('id-ID') : ''} onChange={(e) => setTotal(e.target.value)} placeholder="atau ketik totalnya" data-testid="drawer-counted" /></label>
        <div className={`drw-var${variance === 0 ? ' ok' : variance < 0 ? ' bad' : ' over'}`} role="status" data-testid="drawer-variance">
          <small>{variance === 0 ? 'Pas' : variance < 0 ? 'Kurang' : 'Lebih'}</small><b className="num">{variance === 0 ? rp(0) : `${variance < 0 ? '−' : '+'}${rp(Math.abs(variance))}`}</b>
        </div>
      </div>
      {variance !== 0 && <label className="drw-f"><span>Catatan selisih (wajib)</span><input className="field" value={note} onChange={(e) => setNote(e.target.value)} placeholder="mis. kembalian salah hitung" maxLength={300} data-testid="drawer-note" /></label>}
      <button className="btn pri" disabled={busy || (variance !== 0 && !note.trim())} data-testid="drawer-close">{busy ? 'Menutup…' : 'Tutup sesi laci'}</button>
      {variance !== 0 && <small className="muted">Selisih dicatat di jurnal dan butuh persetujuan manager.</small>}
    </form>
  );
}

function Closed({ s, onPrint }: { s: DrawerSession; onPrint: () => void }) {
  const v = s.variance ?? 0;
  return (
    <div className="drw">
      <div className="drw-sum">
        <div className="drw-big"><small>Dihitung</small><b className="num">{rp(s.countedCash ?? 0)}</b><small>Seharusnya {rp(s.expectedCash)}</small></div>
        <div className={`drw-var${v === 0 ? ' ok' : v < 0 ? ' bad' : ' over'}`} data-testid="drawer-closed-variance"><small>{v === 0 ? 'Pas' : v < 0 ? 'Kurang' : 'Lebih'}</small><b className="num">{v === 0 ? rp(0) : `${v < 0 ? '−' : '+'}${rp(Math.abs(v))}`}</b></div>
      </div>
      {s.closeNote && <p className="muted">Catatan: {s.closeNote}</p>}
      <button className="btn" onClick={onPrint}><Printer size={16} {...IC} />Cetak laporan laci</button>
    </div>
  );
}
