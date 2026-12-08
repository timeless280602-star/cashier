'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, qs, type Invitation, type Member, type Page, type Role } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { formatDateTime } from '@/lib/utils';
import { OutletPicker } from '@/components/outlet-picker';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, TableSkeleton } from '@/components/ui/misc';

export default function StaffPage() {
  const me = useMe();
  const qc = useQueryClient();
  const manage = can(me.data, 'member.manage');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const members = useQuery({
    queryKey: ['members', page, q, status],
    queryFn: () => api.get<Page<Member>>(`/members${qs({ page, q, status })}`),
    placeholderData: (p) => p,
  });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<Role[]>('/roles') });
  const invitations = useQuery({ queryKey: ['invitations'], queryFn: () => api.get<Invitation[]>('/invitations'), enabled: manage });

  const [inviteOpen, setInviteOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [edit, setEdit] = useState<Member | null>(null);
  const [pinFor, setPinFor] = useState<Member | null>(null);
  const [revokeInv, setRevokeInv] = useState<Invitation | null>(null);
  const [suspend, setSuspend] = useState<Member | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['members'] });
    qc.invalidateQueries({ queryKey: ['invitations'] });
    qc.invalidateQueries({ queryKey: ['tenant'] });
  };

  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/invitations/${id}/revoke`),
    onSuccess: () => { toast.success('Undangan dibatalkan'); setRevokeInv(null); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const setStatusM = useMutation({
    mutationFn: (m: Member) => api.patch(`/members/${m.id}`, { status: m.status === 'active' ? 'suspended' : 'active' }),
    onSuccess: (_d, m) => { toast.success(m.status === 'active' ? 'Staf dinonaktifkan dan sesinya diakhiri' : 'Staf diaktifkan'); setSuspend(null); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader
        title="Staf"
        description="Siapa yang bisa masuk, dengan role apa, di outlet mana."
        actions={manage && <Button variant="primary" onClick={() => setInviteOpen(true)}><UserPlus className="h-4 w-4" /> Undang staf</Button>}
      />
      {manage && !!invitations.data?.length && (
        <Card className="mb-6">
          <h2 className="border-b border-border px-4 py-3 text-sm font-bold">Undangan tertunda</h2>
          <ul className="divide-y divide-border">
            {invitations.data.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <span className="font-medium">{i.email}</span>
                <Badge>{i.role.name}</Badge>
                {i.expired ? <Badge tone="warning">Kedaluwarsa</Badge> : <span className="text-xs text-muted">berlaku sampai {formatDateTime(i.expiresAt)}</span>}
                <Button size="sm" variant="danger" className="ml-auto" onClick={() => setRevokeInv(i)}>Batalkan</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-border p-4">
          <Input placeholder="Cari nama atau email" className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Cari staf" />
          <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter status">
            <option value="active">Aktif</option>
            <option value="suspended">Nonaktif</option>
            <option value="all">Semua</option>
          </Select>
        </div>
        {members.isLoading ? (
          <TableSkeleton cols={4} />
        ) : members.error ? (
          <ErrorState message={members.error.message} onRetry={() => members.refetch()} />
        ) : !members.data?.items.length ? (
          <EmptyState icon={<Users className="h-8 w-8" />} title="Tidak ada staf yang cocok" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-4 py-3 font-semibold">Nama</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                  <th className="px-4 py-3 font-semibold">Outlet</th>
                  <th className="px-4 py-3 font-semibold">Keamanan</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border border-t border-border">
                {members.data.items.map((m) => (
                  <tr key={m.id} className={m.status === 'suspended' ? 'opacity-60' : undefined}>
                    <td className="px-4 py-3">
                      <p className="font-semibold">{m.user.name} {m.isSelf && <span className="text-xs font-normal text-muted">(Anda)</span>}</p>
                      <p className="text-xs text-muted">{m.user.email}</p>
                    </td>
                    <td className="px-4 py-3">{m.role.name}{m.status === 'suspended' && <> <Badge tone="danger">Nonaktif</Badge></>}</td>
                    <td className="px-4 py-3 text-xs">{m.allOutlets ? 'Semua outlet' : m.outlets.map((o) => o.name).join(', ') || '-'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={m.hasPin ? 'success' : 'neutral'}>{m.hasPin ? 'PIN terpasang' : 'Tanpa PIN'}</Badge>
                        {m.user.mfaEnabled && <Badge tone="info">MFA</Badge>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {manage && !m.isSelf && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setEdit(m)}>Ubah</Button>
                          <Button size="sm" variant="ghost" onClick={() => setPinFor(m)}>PIN</Button>
                          <Button size="sm" variant={m.status === 'active' ? 'danger' : 'secondary'} onClick={() => setSuspend(m)}>{m.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}</Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {members.data && <Pagination page={page} pageSize={members.data.pageSize} total={members.data.total} onPage={setPage} />}
      </Card>

      {me.data && inviteOpen && <InviteDialog me={me.data} roles={roles.data ?? []} onClose={() => setInviteOpen(false)} onCreated={(l) => { setInviteOpen(false); setLink(l); refresh(); }} />}
      {me.data && edit && <EditMemberDialog me={me.data} member={edit} roles={roles.data ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      {pinFor && <PinDialog member={pinFor} onClose={() => setPinFor(null)} onSaved={() => { setPinFor(null); refresh(); }} />}
      <Dialog open={!!link} onOpenChange={(o) => !o && setLink(null)} title="Undangan dibuat" description="Kirim tautan ini ke staf lewat WhatsApp atau email. Tautan hanya ditampilkan sekali dan berlaku 7 hari.">
        <div className="flex gap-2">
          <Input readOnly value={link ?? ''} onFocus={(e) => e.target.select()} aria-label="Tautan undangan" />
          <Button onClick={async () => { try { await navigator.clipboard.writeText(link ?? ''); toast.success('Tautan disalin'); } catch { toast.error('Salin manual tautan di atas'); } }} aria-label="Salin tautan">
            <Copy className="h-4 w-4" />
          </Button>
        </div>
      </Dialog>
      <ConfirmDialog open={!!revokeInv} onOpenChange={(o) => !o && setRevokeInv(null)} title={`Batalkan undangan ${revokeInv?.email}?`} body="Tautan undangan tidak akan bisa dipakai lagi." confirmLabel="Batalkan undangan" danger loading={revoke.isPending} onConfirm={() => revokeInv && revoke.mutate(revokeInv.id)} />
      <ConfirmDialog
        open={!!suspend}
        onOpenChange={(o) => !o && setSuspend(null)}
        title={suspend?.status === 'active' ? `Nonaktifkan ${suspend?.user.name}?` : `Aktifkan ${suspend?.user.name}?`}
        body={suspend?.status === 'active' ? 'Semua sesi staf ini di bisnis Anda langsung berakhir dan ia tidak bisa masuk sampai diaktifkan lagi.' : 'Staf bisa masuk kembali dengan role dan outlet yang sama.'}
        confirmLabel={suspend?.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
        danger={suspend?.status === 'active'}
        loading={setStatusM.isPending}
        onConfirm={() => suspend && setStatusM.mutate(suspend)}
      />
    </>
  );
}

function InviteDialog({ me, roles, onClose, onCreated }: { me: NonNullable<ReturnType<typeof useMe>['data']>; roles: Role[]; onClose: () => void; onCreated: (link: string) => void }) {
  const errs = useFormErrors();
  const grantable = roles.filter((r) => r.permissions.every((p) => me.tenant!.permissions.includes(p)) && (r.key !== 'owner' || me.tenant!.role.key === 'owner'));
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState(grantable.find((r) => r.key === 'cashier')?.id ?? grantable[0]?.id ?? '');
  const [scope, setScope] = useState({ allOutlets: false, outletIds: me.tenant!.outlets.length === 1 ? [me.tenant!.outlets[0]!.id] : [] as string[] });
  const m = useMutation({ mutationFn: () => api.post<{ link: string }>('/invitations', { email, roleId, ...scope }), onSuccess: (r) => onCreated(r.link), onError: errs.handle });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Undang staf" footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Buat undangan</Button></>}>
      <div className="space-y-4">
        <Field label="Email staf" htmlFor="i-email" error={errs.fields.email}><Input id="i-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Role" htmlFor="i-role" error={errs.fields.roleId}>
          <Select id="i-role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>{grantable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
        </Field>
        <OutletPicker me={me} {...scope} onChange={setScope} error={errs.fields.outletIds} />
      </div>
    </Dialog>
  );
}

function EditMemberDialog({ me, member, roles, onClose, onSaved }: { me: NonNullable<ReturnType<typeof useMe>['data']>; member: Member; roles: Role[]; onClose: () => void; onSaved: () => void }) {
  const errs = useFormErrors();
  const grantable = roles.filter((r) => r.permissions.every((p) => me.tenant!.permissions.includes(p)) && (r.key !== 'owner' || me.tenant!.role.key === 'owner'));
  const [roleId, setRoleId] = useState(member.role.id);
  const [scope, setScope] = useState({ allOutlets: member.allOutlets, outletIds: member.outlets.map((o) => o.id) });
  const m = useMutation({
    mutationFn: () => api.patch(`/members/${member.id}`, { roleId, allOutlets: scope.allOutlets, outletIds: scope.allOutlets ? [] : scope.outletIds }),
    onSuccess: () => { toast.success('Perubahan disimpan'); onSaved(); },
    onError: errs.handle,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Ubah ${member.user.name}`} footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Simpan</Button></>}>
      <div className="space-y-4">
        <Field label="Role" htmlFor="m-role" error={errs.fields.roleId}>
          <Select id="m-role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {!grantable.some((r) => r.id === member.role.id) && <option value={member.role.id}>{member.role.name}</option>}
            {grantable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        <OutletPicker me={me} {...scope} onChange={setScope} error={errs.fields.outletIds} />
      </div>
    </Dialog>
  );
}

function PinDialog({ member, onClose, onSaved }: { member: Member; onClose: () => void; onSaved: () => void }) {
  const errs = useFormErrors();
  const [pin, setPin] = useState('');
  const m = useMutation({ mutationFn: () => api.put(`/members/${member.id}/pin`, { pin }), onSuccess: () => { toast.success('PIN disimpan'); onSaved(); }, onError: errs.handle });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`PIN untuk ${member.user.name}`} description="PIN 6 digit dipakai untuk masuk di perangkat POS/KDS. Mengatur ulang PIN juga membuka kunci setelah salah 5 kali." footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={m.isPending} disabled={pin.length !== 6} onClick={() => m.mutate()}>Simpan PIN</Button></>}>
      <Field label="PIN baru" htmlFor="pin" error={errs.fields.pin}>
        <Input id="pin" inputMode="numeric" type="password" maxLength={6} autoComplete="off" className="text-center text-2xl tracking-[0.5em]" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      </Field>
    </Dialog>
  );
}
