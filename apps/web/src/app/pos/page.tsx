'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudOff, Delete, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError, isNetworkError, type Me } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, Skeleton } from '@/components/ui/misc';
import { Workstation, type Operator } from '@/components/pos/workstation';
import { Kds } from '@/components/kds/kds';
import type { DeviceInfo } from '@/components/pos/context';
import { cacheGet, cachePut } from '@/lib/offline/idb';
import { useReachable } from '@/lib/offline/net';
import { useSync } from '@/lib/offline/outbox';
import { checkPin, forgetPins, getOfflineOperator, offlineStaff, rememberPin, setOfflineOperator, type OfflineOperator, type PinVerifier } from '@/lib/offline/pin';
import { cn } from '@/lib/utils';
import './pos.css';
import './ops.css';

type CachedDevice = DeviceInfo & { cached?: boolean };
const LOGOUT_PENDING = 'tos:pos:logout-pending';

/** The device behind the cookie; while offline, what it was the last time the server answered. */
async function loadDevice(): Promise<CachedDevice> {
  try {
    const d = await api.get<DeviceInfo>('/pos/device');
    await cachePut('device', d);
    return d;
  } catch (e) {
    if (isNetworkError(e)) {
      const c = await cacheGet<DeviceInfo>('device');
      if (c) return { ...c, cached: true };
    }
    // revoked or never activated: nobody may open this till offline with what it remembered
    if (e instanceof ApiError && e.status === 401) await forgetPins();
    throw e;
  }
}

/** Who the server thinks is signed in. A lock pressed while offline signs out as soon as the server answers again. */
async function loadMe(): Promise<Me> {
  if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(LOGOUT_PENDING)) {
    await api.post('/auth/logout').catch((e) => {
      if (isNetworkError(e)) throw e;
    });
    sessionStorage.removeItem(LOGOUT_PENDING);
  }
  return api.get<Me>('/auth/me');
}

/**
 * A registered POS/KDS device: activation, staff picker and PIN pad, then the cashier workstation
 * (concept A "Service Atelier") on a POS, or the kitchen/bar display on a KDS device.
 * Phase 8: when the server cannot be reached the till keeps selling cash, signed in with an offline PIN check.
 */
export default function PosPage() {
  const qc = useQueryClient();
  const reachable = useReachable();
  const device = useQuery({ queryKey: ['pos-device'], queryFn: loadDevice, retry: false, networkMode: 'always' });
  const me = useQuery({ queryKey: ['me'], queryFn: loadMe, retry: false, networkMode: 'always' });
  // the queue of offline sales goes out with the device cookie alone, also while the PIN screen is showing
  useSync();
  const deviceId = device.data?.device.id;
  const [offOp, setOffOp] = useState<OfflineOperator | null>(null);
  useEffect(() => {
    if (deviceId) setOffOp(getOfflineOperator(deviceId));
  }, [deviceId]);

  const offline = !reachable || isNetworkError(me.error);
  const signedIn = me.data?.device && device.data && me.data.device.id === device.data.device.id ? me.data : null;
  // signed in offline, and the same person's server session is still valid once back online: carry on online
  const sameOnline = !!offOp && !offline && signedIn?.tenant?.membershipId === offOp.membershipId;
  useEffect(() => {
    if (sameOnline && deviceId) {
      setOfflineOperator(deviceId, null);
      setOffOp(null);
    }
  }, [sameOnline, deviceId]);

  // the server answers again: ask who is signed in, and refresh what was loaded from the device's cache
  useEffect(() => {
    if (!reachable) return;
    if (isNetworkError(me.error)) qc.invalidateQueries({ queryKey: ['me'] });
    if (isNetworkError(device.error) || device.data?.cached) qc.invalidateQueries({ queryKey: ['pos-device'] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reachable]);

  if (device.isLoading) return <Shell><Skeleton className="h-64 w-full max-w-md" /></Shell>;
  if (device.error)
    return (
      <Shell>
        {isNetworkError(device.error) ? (
          <Card className="w-full max-w-md p-6 text-center">
            <CloudOff className="mx-auto mb-3 h-8 w-8 text-muted" aria-hidden />
            <h1 className="mb-1 text-xl font-bold">Server tidak dapat dihubungi</h1>
            <p className="text-sm text-muted">Perangkat ini belum pernah menyimpan data kasir. Sambungkan ke internet sekali untuk aktivasi; setelah itu kasir tetap bisa menerima tunai saat offline.</p>
          </Card>
        ) : (
          <Activate onDone={() => qc.invalidateQueries({ queryKey: ['pos-device'] })} reason={device.error instanceof ApiError ? device.error.message : undefined} />
        )}
      </Shell>
    );
  const d = device.data!;

  const lock = async () => {
    setOfflineOperator(d.device.id, null);
    setOffOp(null);
    try {
      await api.post('/auth/logout');
    } catch (e) {
      if (isNetworkError(e)) sessionStorage.setItem(LOGOUT_PENDING, '1');
    }
    qc.removeQueries({ queryKey: ['me'] });
    qc.invalidateQueries({ queryKey: ['me'] });
  };
  const signInOffline = (v: PinVerifier) => {
    const op: OfflineOperator = { membershipId: v.membershipId, name: v.name, roleName: v.roleName, permissions: v.permissions, since: Date.now() };
    setOfflineOperator(d.device.id, op);
    setOffOp(op);
  };
  const signedInOnline = () => {
    setOfflineOperator(d.device.id, null);
    setOffOp(null);
    qc.invalidateQueries({ queryKey: ['me'] });
  };

  if (d.device.type === 'pos' && offOp) {
    // signed in offline. Back online: the same person's server session carries on; anyone else signs in again
    if (!offline && !sameOnline && (me.isSuccess || me.isError))
      return (
          <Shell d={d}>
            <PinLogin d={d} onDone={signedInOnline} onOffline={signInOffline} preselect={offOp.membershipId} notice={`Koneksi kembali. ${offOp.name}, masukkan PIN sekali lagi untuk lanjut online. Keranjang tetap tersimpan.`} />
          </Shell>
      );
    const op: Operator = { name: offOp.name, permissions: offOp.permissions, membershipId: offOp.membershipId };
    return <Workstation dev={d} operator={op} onLock={lock} />;
  }
  if (signedIn && d.device.type === 'pos')
    return <Workstation dev={d} operator={{ name: signedIn.user.name, permissions: signedIn.tenant?.permissions ?? [], membershipId: signedIn.tenant?.membershipId ?? '' }} onLock={lock} />;
  if (signedIn && d.device.type === 'kds') return <Kds dev={d} operator={signedIn.user.name} onLock={lock} />;
  return (
    <Shell d={d} offline={offline}>
      <PinLogin d={d} offline={offline && d.device.type === 'pos'} onDone={signedInOnline} onOffline={signInOffline} />
    </Shell>
  );
}

/** Station strip: tenant + outlet, device and operator always visible; no shift gate. */
function Shell({ d, operator, offline, children }: { d?: DeviceInfo; operator?: string; offline?: boolean; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col bg-bg">
      <header className="flex min-h-14 items-center gap-4 bg-shell px-4 text-sm text-shell-text">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md font-[family-name:var(--font-display)] text-xs font-extrabold text-white" style={{ background: d?.tenant.brandColor ?? 'var(--copper)' }}>{(d?.tenant.name ?? 'TO').slice(0, 2).toUpperCase()}</div>
        <p className="min-w-0 truncate font-[family-name:var(--font-display)] font-bold">{d ? `${d.tenant.name} · ${d.outlet.name}` : 'TENANT OS'}</p>
        {d && (
          <div className="ml-auto flex items-center gap-4 whitespace-nowrap">
            {offline && (
              <span className="flex items-center gap-1.5 rounded-md border border-[#d9a441]/50 px-2 py-1 text-xs font-semibold text-[#f0c56a]" role="status">
                <CloudOff className="h-3.5 w-3.5" aria-hidden />Offline
              </span>
            )}
            <span className="hidden h-6 w-px bg-shell-line sm:block" aria-hidden />
            <span className="hidden flex-col leading-tight sm:flex">
              <span>{d.device.name}</span>
              <span className="text-xs text-shell-muted">{d.device.type === 'pos' ? 'Kasir' : 'Dapur/bar'}</span>
            </span>
            {operator && (
              <>
                <span className="h-6 w-px bg-shell-line" aria-hidden />
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[#7fc79a]" aria-hidden />
                  {operator}
                </span>
              </>
            )}
          </div>
        )}
      </header>
      <div className="grid flex-1 place-items-center p-4 md:p-8">{children}</div>
    </main>
  );
}

function Activate({ onDone, reason }: { onDone: () => void; reason?: string }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  return (
    <Card className="w-full max-w-md p-6">
      <h1 className="mb-1 text-2xl font-bold">Aktifkan perangkat</h1>
      <p className="mb-6 text-sm text-muted">{reason && reason !== 'Perangkat belum diaktifkan' ? `${reason} ` : ''}Minta manager membuat kode di menu Perangkat, lalu masukkan di sini.</p>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setLoading(true); setError('');
        try { await api.post('/pos/activate', { code }); onDone(); } catch (err) { setError(err instanceof ApiError ? err.message : 'Gagal'); } finally { setLoading(false); }
      }}>
        <Input aria-label="Kode aktivasi" value={code} maxLength={8} autoFocus className="h-14 text-center font-mono text-2xl tracking-[0.3em]" onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={loading} disabled={code.length !== 8}>Aktifkan</Button>
      </form>
    </Card>
  );
}

function PinLogin({ d, onDone, onOffline, offline, preselect, notice }: { d: DeviceInfo; onDone: () => void; onOffline: (v: PinVerifier) => void; offline?: boolean; preselect?: string; notice?: string }) {
  const qc = useQueryClient();
  const [who, setWho] = useState<DeviceInfo['staff'][number] | null>(() => d.staff.find((s) => s.membershipId === preselect) ?? null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // who may open this till without the server: staff who signed in here with their PIN before
  const known = useQuery({ queryKey: ['pos-offline-staff', d.device.id], queryFn: () => offlineStaff(d.device.id), enabled: d.device.type === 'pos', networkMode: 'always' });
  const canOffline = (id: string) => !!known.data?.some((v) => v.membershipId === id);
  const tryOffline = async (p: string) => {
    const r = await checkPin(d.device.id, who!.membershipId, p);
    if (r.ok) return onOffline(r.v);
    setError(r.message);
    setPin('');
  };
  const submit = async (p: string) => {
    if (!who) return;
    setLoading(true); setError('');
    try {
      if (offline) return await tryOffline(p);
      await api.post('/pos/pin-login', { membershipId: who.membershipId, pin: p });
      if (d.device.type === 'pos') {
        // remember a verifier of this PIN so the same person can open the till when the connection is gone
        const m = await api.get<Me>('/auth/me').catch(() => null);
        if (m) qc.setQueryData(['me'], m);
        void rememberPin({ membershipId: who.membershipId, deviceId: d.device.id, name: who.name, roleName: who.roleName, permissions: m?.tenant?.permissions ?? [] }, p).then(() => qc.invalidateQueries({ queryKey: ['pos-offline-staff'] }));
      }
      onDone();
    } catch (err) {
      // the connection dropped just now: the offline check takes over
      if (isNetworkError(err) && d.device.type === 'pos' && canOffline(who.membershipId)) return await tryOffline(p);
      setError(err instanceof ApiError ? err.message : 'Gagal'); setPin('');
    } finally { setLoading(false); }
  };
  const press = (k: string) => {
    if (loading) return;
    const next = k === 'del' ? pin.slice(0, -1) : (pin + k).slice(0, 6);
    setPin(next);
    if (next.length === 6) submit(next);
  };

  if (!who)
    return (
      <div className="w-full max-w-3xl">
        <div className="mb-4 flex items-baseline justify-between gap-4 border-b border-border pb-3">
          <h1 className="text-[26px] font-bold">Siapa yang bertugas?</h1>
          <span className="text-sm text-muted">{d.outlet.name}</span>
        </div>
        {offline && (
          <p className="mb-4 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="status">
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>Server tidak dapat dihubungi. Staf yang pernah masuk dengan PIN di kasir ini tetap bisa membuka kasir dan menerima tunai; transaksinya dikirim otomatis saat online.</span>
          </p>
        )}
        {d.staff.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted">Belum ada staf dengan PIN untuk outlet ini. Staf mengatur PIN di Keamanan akun, atau manager di menu Staf.</Card>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {d.staff.map((s) => (
              <button key={s.membershipId} onClick={() => setWho(s)} disabled={offline && !canOffline(s.membershipId)} className="flex min-h-24 items-center gap-3 rounded-lg border border-border bg-surface p-4 text-left hover:border-edge hover:bg-raised disabled:cursor-not-allowed disabled:opacity-55">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-md bg-shell font-[family-name:var(--font-display)] text-base font-bold text-shell-text" aria-hidden>
                  {s.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
                </span>
                <span className="min-w-0"><span className="block truncate font-semibold">{s.name}</span><span className="block text-xs text-muted">{s.roleName}{offline && !canOffline(s.membershipId) ? ' · perlu online sekali' : ''}</span></span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  return (
    <section className="w-full max-w-sm overflow-hidden rounded-lg border border-border bg-surface" aria-label="Masukkan PIN">
      <div className="p-6 pb-4">
        <button className="mb-4 min-h-9 text-sm font-semibold text-muted hover:text-text" onClick={() => { setWho(null); setPin(''); setError(''); }}>← Ganti staf</button>
        {notice && <p className="mb-4 rounded-md border border-border bg-raised p-3 text-sm" role="status">{notice}</p>}
        {offline && <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-warning-text"><CloudOff className="h-3.5 w-3.5" aria-hidden />Masuk offline: PIN diperiksa di perangkat ini</p>}
        <p className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl font-bold"><Lock className="h-4 w-4" /> {who.name}</p>
        <div className="mt-6 flex justify-center gap-3" aria-label={`${pin.length} dari 6 digit`}>
          {Array.from({ length: 6 }).map((_, i) => <span key={i} className={cn('h-3.5 w-3.5 rounded-[3px] border-2 border-edge', i < pin.length && 'border-shell bg-shell dark:border-text dark:bg-text')} />)}
        </div>
        {error && <p role="alert" className="mt-4 text-center text-sm text-danger-text">{error}</p>}
      </div>
      <div className="grid grid-cols-3 gap-px border-t border-border bg-border">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k) =>
          k === '' ? <span key="blank" className="bg-surface" /> : (
            <button key={k} onClick={() => press(k)} disabled={loading} className="h-16 bg-surface font-[family-name:var(--font-display)] text-2xl font-bold hover:bg-raised disabled:opacity-50" aria-label={k === 'del' ? 'Hapus digit' : k}>
              {k === 'del' ? <Delete className="mx-auto h-6 w-6" /> : k}
            </button>
          ),
        )}
      </div>
    </section>
  );
}
