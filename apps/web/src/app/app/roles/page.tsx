'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ALL_PERMISSIONS, PERMISSIONS } from '@tenant-os/contracts';
import { api, type Role } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Badge, Card, ErrorState, PageHeader, TableSkeleton } from '@/components/ui/misc';

export default function RolesPage() {
  const me = useMe();
  const qc = useQueryClient();
  const manage = can(me.data, 'role.manage');
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<Role[]>('/roles') });
  const [edit, setEdit] = useState<Role | 'new' | null>(null);
  const [del, setDel] = useState<Role | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/roles/${id}`),
    onSuccess: () => { toast.success('Role dihapus'); setDel(null); qc.invalidateQueries({ queryKey: ['roles'] }); },
    onError: (e) => toast.error(e.message),
  });
  const mine = me.data?.tenant?.permissions ?? [];
  const editable = (r: Role) => manage && r.key !== 'owner' && r.id !== undefined && r.permissions.every((p) => mine.includes(p));

  return (
    <>
      <PageHeader title="Role & izin" description="Role bawaan bisa diubah izinnya; role owner selalu memiliki semua izin." actions={manage && <Button variant="primary" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Role baru</Button>} />
      <Card>
        {roles.isLoading ? <TableSkeleton /> : roles.error ? <ErrorState message={roles.error.message} onRetry={() => roles.refetch()} /> : (
          <ul className="divide-y divide-border">
            {roles.data!.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-4">
                <div className="min-w-48 flex-1">
                  <p className="font-semibold">{r.name} {r.key === 'owner' && <Lock className="inline h-3.5 w-3.5 text-muted" aria-label="Terkunci" />}</p>
                  <p className="text-xs text-muted">{r.isSystem ? 'Bawaan' : 'Kustom'} · {r.memberCount} staf</p>
                </div>
                <div className="flex flex-[2] flex-wrap gap-1">
                  {r.permissions.length ? r.permissions.map((p) => <Badge key={p}>{PERMISSIONS[p as keyof typeof PERMISSIONS] ?? p}</Badge>) : <span className="text-xs text-muted">Belum ada izin di Phase 1</span>}
                </div>
                {editable(r) && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>Ubah</Button>
                    {!r.isSystem && <Button size="sm" variant="danger" onClick={() => setDel(r)}>Hapus</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {edit && <RoleDialog role={edit} mine={mine} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ['roles'] }); }} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={`Hapus role ${del?.name}?`} body="Role yang masih dipakai staf atau undangan tertunda tidak bisa dihapus." confirmLabel="Hapus" danger loading={remove.isPending} onConfirm={() => del && remove.mutate(del.id)} />
    </>
  );
}

function RoleDialog({ role, mine, onClose, onSaved }: { role: Role | 'new'; mine: string[]; onClose: () => void; onSaved: () => void }) {
  const errs = useFormErrors();
  const [name, setName] = useState(role === 'new' ? '' : role.name);
  const [perms, setPerms] = useState<string[]>(role === 'new' ? [] : role.permissions);
  const m = useMutation({
    mutationFn: () => (role === 'new' ? api.post('/roles', { name, permissions: perms }) : api.patch(`/roles/${role.id}`, { name, permissions: perms })),
    onSuccess: () => { toast.success('Role disimpan'); onSaved(); },
    onError: errs.handle,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={role === 'new' ? 'Role baru' : `Ubah ${role.name}`} description="Anda hanya bisa memberi izin yang Anda miliki sendiri." footer={<><Button variant="ghost" onClick={onClose}>Batal</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Simpan</Button></>}>
      <div className="space-y-4">
        <Field label="Nama role" htmlFor="r-name" error={errs.fields.name}><Input id="r-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-semibold">Izin</legend>
          {ALL_PERMISSIONS.map((p) => {
            const allowed = mine.includes(p);
            return (
              <label key={p} className={`flex min-h-10 items-center gap-3 text-sm ${allowed ? '' : 'opacity-40'}`}>
                <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" disabled={!allowed} checked={perms.includes(p)} onChange={(e) => setPerms(e.target.checked ? [...perms, p] : perms.filter((x) => x !== p))} />
                <span>{PERMISSIONS[p]}</span>
                <code className="ml-auto text-xs text-muted">{p}</code>
              </label>
            );
          })}
          {errs.fields.permissions && <p className="text-sm text-primary-text">{errs.fields.permissions}</p>}
        </fieldset>
      </div>
    </Dialog>
  );
}
