'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useFormErrors, useMe } from '@/lib/hooks';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Badge, Card, PageHeader, Skeleton } from '@/components/ui/misc';

interface SessionRow { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean; deviceId: string | null }

export default function SecurityPage() {
  const me = useMe();
  const qc = useQueryClient();
  return (
    <>
      <PageHeader title="Keamanan akun" description={me.data?.user.email} />
      <div className="grid gap-6 lg:grid-cols-2">
        <PasswordCard />
        <MfaCard enabled={!!me.data?.user.mfaEnabled} onChange={() => qc.invalidateQueries({ queryKey: ['me'] })} />
        {me.data?.tenant && <PinCard />}
        <SessionsCard />
      </div>
    </>
  );
}

function PasswordCard() {
  const errs = useFormErrors();
  const [f, setF] = useState({ currentPassword: '', newPassword: '' });
  const m = useMutation({ mutationFn: () => api.post('/auth/password', f), onSuccess: () => { toast.success('Password diubah. Sesi lain sudah dikeluarkan.'); setF({ currentPassword: '', newPassword: '' }); }, onError: errs.handle });
  return (
    <Card className="p-6">
      <h2 className="mb-4 text-lg font-bold">Password</h2>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="Password saat ini" htmlFor="pw-cur" error={errs.fields.currentPassword}><Input id="pw-cur" type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
        <Field label="Password baru" htmlFor="pw-new" error={errs.fields.newPassword} hint="Minimal 10 karakter, huruf dan angka."><Input id="pw-new" type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
        <Button type="submit" loading={m.isPending}>Ubah password</Button>
      </form>
    </Card>
  );
}

function MfaCard({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [disableOpen, setDisableOpen] = useState(false);
  const [pw, setPw] = useState('');
  const errs = useFormErrors();
  useEffect(() => { if (setup) QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 }).then(setQr); }, [setup]);
  const start = useMutation({ mutationFn: () => api.post<{ secret: string; otpauthUrl: string }>('/auth/mfa/setup'), onSuccess: setSetup, onError: errs.handle });
  const enable = useMutation({ mutationFn: () => api.post('/auth/mfa/enable', { code }), onSuccess: () => { toast.success('Verifikasi dua langkah aktif'); setSetup(null); setCode(''); onChange(); }, onError: errs.handle });
  const disable = useMutation({ mutationFn: () => api.post('/auth/mfa/disable', { code, password: pw }), onSuccess: () => { toast.success('Verifikasi dua langkah dimatikan'); setDisableOpen(false); setCode(''); setPw(''); onChange(); }, onError: errs.handle });
  return (
    <Card className="p-6">
      <div className="mb-2 flex items-center justify-between"><h2 className="text-lg font-bold">Verifikasi dua langkah</h2>{enabled ? <Badge tone="success">Aktif</Badge> : <Badge>Mati</Badge>}</div>
      <p className="mb-4 text-sm text-muted">Setelah password, masukkan kode 6 digit dari Google Authenticator, 1Password, atau aplikasi sejenis.</p>
      {enabled ? (
        <Button variant="danger" onClick={() => { errs.clear(); setDisableOpen(true); }}>Matikan</Button>
      ) : setup ? (
        <div className="space-y-4">
          {qr ? <img src={qr} alt="QR code untuk aplikasi autentikator" className="h-[200px] w-[200px] rounded-md bg-white p-2" /> : <Skeleton className="h-[200px] w-[200px]" />}
          <p className="text-xs text-muted">Tidak bisa scan? Masukkan kunci ini: <code className="break-all">{setup.secret}</code></p>
          <Field label="Kode dari aplikasi" htmlFor="mfa-code" error={errs.fields.code}><Input id="mfa-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          <Button variant="primary" loading={enable.isPending} disabled={code.length !== 6} onClick={() => enable.mutate()}>Aktifkan</Button>
        </div>
      ) : (
        <Button variant="primary" loading={start.isPending} onClick={() => start.mutate()}>Siapkan</Button>
      )}
      <Dialog open={disableOpen} onOpenChange={setDisableOpen} title="Matikan verifikasi dua langkah" footer={<><Button variant="ghost" onClick={() => setDisableOpen(false)}>Batal</Button><Button variant="danger" loading={disable.isPending} onClick={() => disable.mutate()}>Matikan</Button></>}>
        <div className="space-y-4">
          <Field label="Password" htmlFor="d-pw" error={errs.fields.password}><Input id="d-pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Field label="Kode dari aplikasi" htmlFor="d-code" error={errs.fields.code}><Input id="d-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
        </div>
      </Dialog>
    </Card>
  );
}

function PinCard() {
  const errs = useFormErrors();
  const [pin, setPin] = useState('');
  const m = useMutation({ mutationFn: () => api.post('/auth/pin', { pin }), onSuccess: () => { toast.success('PIN disimpan'); setPin(''); }, onError: errs.handle });
  return (
    <Card className="p-6">
      <h2 className="mb-2 text-lg font-bold">PIN perangkat</h2>
      <p className="mb-4 text-sm text-muted">PIN 6 digit untuk masuk cepat di tablet kasir atau layar dapur bisnis ini.</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="PIN baru" htmlFor="own-pin" error={errs.fields.pin}><Input id="own-pin" type="password" inputMode="numeric" maxLength={6} className="w-40 text-center tracking-[0.4em]" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></Field>
        <Button type="submit" loading={m.isPending} disabled={pin.length !== 6}>Simpan PIN</Button>
      </form>
    </Card>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<SessionRow[]>('/auth/sessions') });
  const revoke = useMutation({ mutationFn: (id: string) => api.del(`/auth/sessions/${id}`), onSuccess: () => { toast.success('Sesi diakhiri'); qc.invalidateQueries({ queryKey: ['sessions'] }); } });
  return (
    <Card className="p-6">
      <h2 className="mb-4 text-lg font-bold">Sesi aktif</h2>
      {s.isLoading ? <Skeleton className="h-24" /> : (
        <ul className="divide-y divide-border">
          {s.data?.map((x) => (
            <li key={x.id} className="flex items-center gap-3 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{x.deviceId ? 'Perangkat POS/KDS' : browserName(x.userAgent)} {x.current && <Badge tone="success">Sesi ini</Badge>}</p>
                <p className="text-xs text-muted">{x.ip ?? '-'} · aktif {formatDateTime(x.lastSeenAt)}</p>
              </div>
              {!x.current && <Button size="sm" variant="danger" loading={revoke.isPending && revoke.variables === x.id} onClick={() => revoke.mutate(x.id)}>Akhiri</Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function browserName(ua: string | null) {
  if (!ua) return 'Peramban';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Peramban';
  return [br, os].filter(Boolean).join(' di ');
}
