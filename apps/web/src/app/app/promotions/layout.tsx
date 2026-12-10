'use client';
import { Ticket, TicketPercent } from 'lucide-react';
import type { ReactNode } from 'react';
import { can, useMe } from '@/lib/hooks';
import { Workspace } from '@/components/money/tabs';
import { EmptyState } from '@/components/ui/misc';

export default function PromotionsLayout({ children }: { children: ReactNode }) {
  const me = useMe();
  const manage = can(me.data, 'promotions.manage');
  if (me.data && !manage && !can(me.data, 'customers.read'))
    return <EmptyState title="Tidak ada akses promo" body="Minta owner menambahkan izin kelola promo ke role Anda." />;
  return (
    <Workspace
      title="Promo & voucher"
      label="Bagian promo"
      description="Promo otomatis dihitung sama persis di kasir, di HP tamu, dan di server. Total tidak pernah minus; voucher berkuota tidak bisa dipakai melebihi kuotanya meski dipakai bersamaan."
      tabs={[
        { href: '/app/promotions', label: 'Promo', icon: TicketPercent },
        { href: '/app/promotions/vouchers', label: 'Kode voucher', icon: Ticket, show: manage },
      ]}
    >
      {children}
    </Workspace>
  );
}
