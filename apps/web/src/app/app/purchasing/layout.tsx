'use client';
import { FileText, Truck, Undo2, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { can, useMe } from '@/lib/hooks';
import { Workspace } from '@/components/money/tabs';
import { EmptyState } from '@/components/ui/misc';

export default function PurchasingLayout({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.data && !can(me.data, 'purchasing.read'))
    return <EmptyState title="Tidak ada akses pembelian" body="Minta owner menambahkan izin lihat pembelian ke role Anda." />;
  return (
    <Workspace
      title="Pembelian"
      label="Bagian pembelian"
      description="PO tidak mengubah stok. Stok bertambah saat barang diterima, sebanyak yang benar-benar datang; pembelian tempo menjadi tagihan."
      tabs={[
        { href: '/app/purchasing', label: 'Pesanan pembelian', icon: Truck },
        { href: '/app/purchasing/bills', label: 'Tagihan & hutang', icon: FileText },
        { href: '/app/purchasing/suppliers', label: 'Pemasok', icon: Users },
        { href: '/app/purchasing/returns', label: 'Retur', icon: Undo2 },
      ]}
    >
      {children}
    </Workspace>
  );
}
