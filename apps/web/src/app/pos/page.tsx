'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Delete, Lock, LogOut } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, type Me } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, Skeleton } from '@/components/ui/misc';
import { Workstation } from '@/components/pos/workstation';
import type { DeviceInfo } from '@/components/pos/context';
import { cn } from '@/lib/utils';
import './pos.css';

/**
 * A registered POS/KDS device: activation, staff picker and PIN pad, then the cashier workstation
 * (concept A "Service Atelier"). KDS devices keep the signed-in card until the KDS arrives in Phase 3.
 */
export default function PosPage() {
  const qc = useQueryClient();
  const device = useQuery({ queryKey: ['pos-device'], queryFn: () => api.get<DeviceInfo>('/pos/device'), retry: false });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), retry: false });
  const signedIn = me.data?.device && device.data && me.data.device.id === device.data.device.id ? me.data : null;

  if (device.isLoading) return <Shell><Skeleton className="h-64 w-full max-w-md" /></Shell>;
  if (device.error) return <Shell><Activate onDone={() => qc.invalidateQueries({ queryKey: ['pos-device'] })} reason={device.error instanceof ApiError ? device.error.message : undefined} /></Shell>;
  const d = device.data!;
  const lock = async () => {
    await api.post('/auth/logout');
    qc.invalidateQueries({ queryKey: ['me'] });
  };
  if (signedIn && d.device.type === 'pos')
    return <Workstation dev={d} operator={{ name: signedIn.user.name, permissions: signedIn.tenant?.permissions ?? [] }} onLock={lock} />;
  if (signedIn)
    return (
      <Shell d={d} operator={signedIn.user.name}>
        <section className="grid w-full max-w-3xl overflow-hidden rounded-lg border border-border bg-surface md:grid-cols-[minmax(0,1fr)_280px]" aria-label="Sesi kasir">
          <div className="p-6 md:p-8">
            <p className="text-sm text-muted">Masuk sebagai</p>
            <h1 className="mt-1 text-[28px] font-bold leading-tight">{signedIn.user.name}</h1>
            <dl className="mt-5 border-t border-border text-sm">
              {[
                ['Outlet', d.outlet.name],
                ['Perangkat', d.device.name],
                ['Mode', d.device.type === 'pos' ? 'Kasir' : 'Dapur/bar'],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 border-b border-border py-2.5">
                  <dt className="text-muted">{k}</dt>
                  <dd className="font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 border-l-[3px] border-copper bg-select px-4 py-3 text-sm">Layar dapur/bar (KDS) tersedia di Phase 3. Sesi PIN, outlet, dan perangkat sudah tercatat di audit log.</p>
          </div>
          <div className="flex flex-col justify-end gap-3 bg-shell p-6 text-shell-text">
            <p className="text-sm text-shell-muted">Tinggalkan perangkat dengan aman. Staf berikutnya masuk dengan PIN masing-masing.</p>
            <Button size="lg" className="w-full border-shell-line bg-shell-2 text-shell-text hover:border-shell-muted" onClick={async () => { await api.post('/auth/logout'); qc.invalidateQueries({ queryKey: ['me'] }); }}>
              <LogOut className="h-4 w-4" /> Kunci layar
            </Button>
          </div>
        </section>
      </Shell>
    );
  return <Shell d={d}><PinLogin d={d} onDone={() => qc.invalidateQueries({ queryKey: ['me'] })} /></Shell>;
}

/** Station strip: tenant + outlet, device and operator always visible; no shift gate. */
function Shell({ d, operator, children }: { d?: DeviceInfo; operator?: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col bg-bg">
      <header className="flex min-h-14 items-center gap-4 bg-shell px-4 text-sm text-shell-text">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md font-[family-name:var(--font-display)] text-xs font-extrabold text-white" style={{ background: d?.tenant.brandColor ?? 'var(--copper)' }}>{(d?.tenant.name ?? 'TO').slice(0, 2).toUpperCase()}</div>
        <p className="min-w-0 truncate font-[family-name:var(--font-display)] font-bold">{d ? `${d.tenant.name} · ${d.outlet.name}` : 'TENANT OS'}</p>
        {d && (
          <div className="ml-auto flex items-center gap-4 whitespace-nowrap">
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

function PinLogin({ d, onDone }: { d: DeviceInfo; onDone: () => void }) {
  const [who, setWho] = useState<DeviceInfo['staff'][number] | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const submit = async (p: string) => {
    if (!who) return;
    setLoading(true); setError('');
    try { await api.post('/pos/pin-login', { membershipId: who.membershipId, pin: p }); onDone(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Gagal'); setPin(''); }
    finally { setLoading(false); }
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
        {d.staff.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted">Belum ada staf dengan PIN untuk outlet ini. Staf mengatur PIN di Keamanan akun, atau manager di menu Staf.</Card>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {d.staff.map((s) => (
              <button key={s.membershipId} onClick={() => setWho(s)} className="flex min-h-24 items-center gap-3 rounded-lg border border-border bg-surface p-4 text-left hover:border-edge hover:bg-raised">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-md bg-shell font-[family-name:var(--font-display)] text-base font-bold text-shell-text" aria-hidden>
                  {s.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
                </span>
                <span className="min-w-0"><span className="block truncate font-semibold">{s.name}</span><span className="block text-xs text-muted">{s.roleName}</span></span>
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
