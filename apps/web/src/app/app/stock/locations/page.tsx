'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Store, Warehouse } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { StockLocation } from '@/lib/stock';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Badge, ErrorState, TableSkeleton } from '@/components/ui/misc';

export default function LocationsPage() {
  const { perms, setLocationId } = useStock();
  const router = useRouter();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['stock-locations', 'all'],
    queryFn: () => api.get<StockLocation[]>('/inventory/locations?all=1'),
  });
  const [editing, setEditing] = useState<StockLocation | 'new' | null>(null);
  const status = useMutation({
    mutationFn: (l: StockLocation) =>
      api.patch<StockLocation>(`/inventory/locations/${l.id}`, {
        status: l.status === 'active' ? 'archived' : 'active',
      }),
    onSuccess: (l) => {
      toast.success(l.status === 'archived' ? `${l.name} diarsipkan` : `${l.name} aktif lagi`);
      qc.invalidateQueries({ queryKey: ['stock-locations'] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal'),
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-60 max-w-3xl flex-1 text-sm text-muted">
          Setiap outlet otomatis punya lokasi stok. Tambahkan gudang pusat bila bahan disimpan di satu tempat
          lalu dikirim ke outlet lewat transfer.
        </p>
        {perms.manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> Tambah gudang
          </Button>
        )}
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {list.isLoading ? (
          <TableSkeleton cols={4} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-semibold">Lokasi</th>
                <th className="px-3 py-2.5 font-semibold">Jenis</th>
                <th className="px-3 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 text-right font-semibold">
                  <span className="sr-only">Aksi</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.data?.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5">
                    <span className="flex items-center gap-2 font-semibold">
                      {l.kind === 'warehouse' ? (
                        <Warehouse className="h-4 w-4 text-muted" aria-hidden />
                      ) : (
                        <Store className="h-4 w-4 text-muted" aria-hidden />
                      )}
                      {l.name}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">{l.kind === 'warehouse' ? 'Gudang' : 'Outlet'}</td>
                  <td className="px-3 py-2.5">
                    <Badge tone={l.status === 'active' ? 'success' : 'neutral'}>
                      {l.status === 'active' ? 'Aktif' : 'Diarsipkan'}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-2">
                      {l.status === 'active' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setLocationId(l.id);
                            router.push('/app/stock');
                          }}
                        >
                          Lihat stok
                        </Button>
                      )}
                      {perms.manage && l.kind === 'warehouse' && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setEditing(l)}>
                            Ganti nama
                          </Button>
                          <Button
                            size="sm"
                            variant={l.status === 'active' ? 'danger' : 'secondary'}
                            loading={status.isPending && status.variables?.id === l.id}
                            onClick={() => status.mutate(l)}
                          >
                            {l.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
                          </Button>
                        </>
                      )}
                      {l.kind === 'outlet' && (
                        <span className="text-xs text-muted">Ikut nama & status outlet</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing && <NameDialog loc={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function NameDialog({ loc, onClose }: { loc: StockLocation | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(loc?.name ?? '');
  const save = useMutation({
    mutationFn: () =>
      loc
        ? api.patch<StockLocation>(`/inventory/locations/${loc.id}`, { name: name.trim() })
        : api.post<StockLocation>('/inventory/locations', { name: name.trim() }),
    onSuccess: (l) => {
      toast.success(loc ? 'Nama disimpan' : `${l.name} ditambahkan`);
      qc.invalidateQueries({ queryKey: ['stock-locations'] });
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal'),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={loc ? `Ganti nama ${loc.name}` : 'Tambah gudang'}
      description={
        loc
          ? undefined
          : 'Gudang tidak menjual; stoknya masuk lewat penerimaan barang dan keluar lewat transfer ke outlet.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={!name.trim()}
            onClick={() => save.mutate()}
          >
            Simpan
          </Button>
        </>
      }
    >
      <Field label="Nama gudang" htmlFor="loc-name">
        <Input
          id="loc-name"
          value={name}
          maxLength={60}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="mis. Gudang Pusat Kemang"
        />
      </Field>
    </Dialog>
  );
}
