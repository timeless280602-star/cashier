'use client';
import { Gift, MessageSquareText, Contact } from 'lucide-react';
import type { ReactNode } from 'react';
import { can, useMe } from '@/lib/hooks';
import { Workspace } from '@/components/money/tabs';
import { EmptyState } from '@/components/ui/misc';

export default function CustomersLayout({ children }: { children: ReactNode }) {
  const me = useMe();
  const read = can(me.data, 'customers.read');
  if (me.data && !read && !can(me.data, 'loyalty.manage'))
    return <EmptyState title="Tidak ada akses pelanggan" body="Minta owner menambahkan izin lihat pelanggan ke role Anda." />;
  return (
    <Workspace
      title="Pelanggan & poin"
      label="Bagian pelanggan"
      description="Member terdaftar dengan persetujuan. Poin masuk saat pesanan lunas, kembali saat dibatalkan, dan ditarik sebagian saat refund; semua tercatat di buku poin yang tidak bisa diubah."
      tabs={[
        { href: '/app/customers', label: 'Member', icon: Contact, show: read },
        { href: '/app/customers/loyalty', label: 'Program poin', icon: Gift },
        { href: '/app/customers/reviews', label: 'Ulasan', icon: MessageSquareText, show: read },
      ]}
    >
      {children}
    </Workspace>
  );
}
