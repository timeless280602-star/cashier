import { z } from 'zod';

/** Phase 8d: what the notification centre reports. */
export const NOTIFICATION_KINDS = ['order_new', 'low_stock', 'expiring', 'po_approval', 'bill_due', 'refund', 'suspicious', 'sync_failed', 'daily_summary'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NOTIFICATION_LABEL: Record<NotificationKind, string> = {
  order_new: 'Pesanan QR menunggu bayar',
  low_stock: 'Stok menipis',
  expiring: 'Bahan hampir kedaluwarsa',
  po_approval: 'PO menunggu persetujuan',
  bill_due: 'Tagihan pemasok jatuh tempo',
  refund: 'Refund',
  suspicious: 'Aktivitas mencurigakan',
  sync_failed: 'Transaksi offline perlu ditinjau',
  daily_summary: 'Ringkasan harian',
};
export const notificationListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unread: z.enum(['1', 'true']).optional(),
});
export const notificationReadSchema = z.object({ ids: z.array(z.string().uuid()).max(200).optional() }).strict();
