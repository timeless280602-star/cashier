'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Delete, Lock, LogOut } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, type Me } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface DeviceInfo {
  device: { id: string; name: string; type: 'pos' | 'kds' };
  outlet: { id: string; name: string; code: string };
  tenant: { name: string; brandColor: string };
  staff: { membershipId: string; name: string; roleName: string }[];
}

/**
 * Lock screen of a registered POS/KDS device: activation, staff picker, PIN pad.
 * The selling screen itself arrives in Phase 2; this page proves the device and PIN session flow.
 */
export default function PosPage() {
  const qc = useQueryClient();
  const device = useQuery({ queryKey: ['pos-device'], queryFn: () => api.get<DeviceInfo>('/pos/device'), retry: false });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), retry: false });
  const signedIn = me.data?.device && device.data && me.data.device.id === device.data.device.id ? me.data : null;

  if (device.isLoading) return <Shell><Skeleton className="h-64 w-full max-w-md" /></Shell>;
  if (device.error) return <Shell><Activate onDone={() => qc.invalidateQueries({ queryKey: ['pos-device'] })} reason={device.error instanceof ApiError ? device.error.message : undefined} /></Shell>;
  const d = device.data!;
  if (signedIn)
    return (
      <Shell d={d}>
        <Card className="w-full max-w-md p-8 text-center">
          <p className="text-sm text-muted">Masuk sebagai</p>
          <p className="mt-1 text-2xl font-bold">{signedIn.user.name}</p>
          <p className="mt-1 text-sm text-muted">{d.outlet.name} · {d.device.type === 'pos' ? 'Kasir' : 'Dapur/bar'}</p>
          <p className="mx-auto mt-6 max-w-xs rounded-lg border border-border bg-bg px-4 py-3 text-sm text-muted">Layar penjualan tersedia di Phase 2. Sesi PIN, outlet, dan perangkat sudah tercatat di audit log.</p>
          <Button className="mt-6" size="lg" onClick={async () => { await api.post('/auth/logout'); qc.invalidateQueries({ queryKey: ['me'] }); }}>
            <LogOut className="h-4 w-4" /> Kunci layar
          </Button>
        </Card>
      </Shell>
    );
  return <Shell d={d}><PinLogin d={d} onDone={() => qc.invalidateQueries({ queryKey: ['me'] })} /></Shell>;
}

function Shell({ d, children }: { d?: DeviceInfo; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center gap-3 border-b border-border bg-surface px-4">
        <div className="grid h-8 w-8 place-items-center rounded-md text-xs font-extrabold text-white" style={{ background: d?.tenant.brandColor ?? '#DC2626' }}>{(d?.tenant.name ?? 'TO').slice(0, 2).toUpperCase()}</div>
        <p className="font-bold">{d ? `${d.tenant.name} · ${d.outlet.name}` : 'TENANT OS'}</p>
        {d && <p className="ml-auto text-sm text-muted">{d.device.name}</p>}
      </header>
      <div className="grid flex-1 place-items-center p-4">{children}</div>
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
        {error && <p role="alert" className="text-sm text-primary-text">{error}</p>}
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
      <div className="w-full max-w-2xl">
        <h1 className="mb-4 text-center text-xl font-bold">Siapa yang bertugas?</h1>
        {d.staff.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted">Belum ada staf dengan PIN untuk outlet ini. Staf mengatur PIN di Keamanan akun, atau manager di menu Staf.</Card>
        ) : (
          <div className="flex flex-wrap justify-center gap-3">
            {d.staff.map((s) => (
              <button key={s.membershipId} onClick={() => setWho(s)} className="min-h-24 w-[calc(50%-0.375rem)] rounded-xl sm:w-52 border border-border bg-surface p-4 text-left hover:border-muted">
                <p className="font-semibold">{s.name}</p><p className="text-xs text-muted">{s.roleName}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  return (
    <Card className="w-full max-w-sm p-6">
      <button className="mb-4 text-sm text-muted hover:text-text" onClick={() => { setWho(null); setPin(''); setError(''); }}>← Ganti staf</button>
      <p className="flex items-center gap-2 text-lg font-bold"><Lock className="h-4 w-4" /> {who.name}</p>
      <div className="my-6 flex justify-center gap-3" aria-label={`${pin.length} dari 6 digit`}>
        {Array.from({ length: 6 }).map((_, i) => <span key={i} className={cn('h-4 w-4 rounded-full border border-muted', i < pin.length && 'border-text bg-text')} />)}
      </div>
      {error && <p role="alert" className="mb-3 text-center text-sm text-primary-text">{error}</p>}
      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k) =>
          k === '' ? <span key="blank" /> : (
            <button key={k} onClick={() => press(k)} disabled={loading} className="h-16 rounded-xl border border-border bg-bg text-2xl font-semibold hover:bg-surface disabled:opacity-50" aria-label={k === 'del' ? 'Hapus digit' : k}>
              {k === 'del' ? <Delete className="mx-auto h-6 w-6" /> : k}
            </button>
          ),
        )}
      </div>
    </Card>
  );
}
