import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { NotificationKind, UserPreferences } from '@tenant-os/contracts';
import { Prisma } from '@tenant-os/db';
import type { TenantAuth } from '../../common/auth-context';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { RedisService } from '../../infra/redis.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

/**
 * Phase 8d: the notification centre.
 *
 * Notifications are not pushed from every feature: a scanner looks at the state of each business (every minute and
 * when someone opens the bell) and writes one row per fact, keyed so that the same fact never notifies twice
 * (`refund:<id>`, `low:<item>:<location>:<day>`). Each row carries the permission needed to see it and, when it
 * belongs to one outlet, that outlet: a person sees what their role and outlets allow, minus the kinds they muted.
 * Read state is per person.
 */
@Injectable()
export class NotificationsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Notifications');
  private timer?: NodeJS.Timeout;
  private last = 0;

  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.NOTIFY_SCAN_MS) return;
    this.timer = setInterval(() => void this.scan().catch((e) => this.log.error(e)), this.cfg.NOTIFY_SCAN_MS);
    this.timer.unref();
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One scan for every business (one API replica at a time). Returns the number of new notifications. */
  async scan(): Promise<number> {
    const token = randomUUID();
    if (!(await this.redis.client.set('lock:notify-scan', token, 'PX', 60_000, 'NX'))) return 0;
    try {
      let n = 0;
      for (const q of SCANS) n += await this.db.system.$executeRaw(q);
      await this.db.system.$executeRaw`DELETE FROM notifications WHERE created_at < now() - interval '60 days'`;
      this.last = Date.now();
      return n;
    } finally {
      if ((await this.redis.client.get('lock:notify-scan')) === token) await this.redis.client.del('lock:notify-scan');
    }
  }

  private async fresh() {
    if (Date.now() - this.last > 15_000) await this.scan().catch((e) => this.log.error(e));
  }

  private async mute(userId: string): Promise<NotificationKind[]> {
    const u = await this.db.system.user.findUnique({ where: { id: userId }, select: { preferences: true } });
    return ((u?.preferences ?? {}) as UserPreferences).notifications?.mute ?? [];
  }

  private visible(auth: TenantAuth, mute: NotificationKind[]) {
    const outlets = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
    return Prisma.sql`n.perm = ANY(${auth.tenant.permissions}::text[])
      ${outlets ? Prisma.sql`AND (n.outlet_id IS NULL OR n.outlet_id = ANY(${outlets}::uuid[]))` : Prisma.empty}
      ${mute.length ? Prisma.sql`AND NOT (n.kind = ANY(${mute}::text[]))` : Prisma.empty}
      AND n.created_at > now() - interval '30 days'`;
  }

  async list(auth: TenantAuth, q: { limit: number; unread?: string }) {
    await this.fresh();
    const mute = await this.mute(auth.user.id);
    return this.db.tenant(ctx(auth), async (tx) => {
      const where = this.visible(auth, mute);
      const items = await tx.$queryRaw<{ id: string; kind: string; severity: string; title: string; body: string; href: string | null; outlet_id: string | null; created_at: Date; read: boolean }[]>`
        SELECT n.id, n.kind, n.severity, n.title, n.body, n.href, n.outlet_id, n.created_at, (r.user_id IS NOT NULL) AS read
        FROM notifications n LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ${auth.user.id}::uuid
        WHERE ${where} ${q.unread ? Prisma.sql`AND r.user_id IS NULL` : Prisma.empty}
        ORDER BY n.created_at DESC LIMIT ${q.limit}`;
      const [c] = await tx.$queryRaw<{ unread: number }[]>`
        SELECT count(*)::int AS unread FROM notifications n
        WHERE ${where} AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ${auth.user.id}::uuid)`;
      return {
        unread: c?.unread ?? 0,
        mute,
        items: items.map((i) => ({ id: i.id, kind: i.kind, severity: i.severity, title: i.title, body: i.body, href: i.href, outletId: i.outlet_id, createdAt: i.created_at, read: i.read })),
      };
    });
  }

  /** Marks the given notifications (or everything this person can see) as read. */
  async read(auth: TenantAuth, ids?: string[]) {
    const mute = await this.mute(auth.user.id);
    return this.db.tenant(ctx(auth), async (tx) => {
      const n = await tx.$executeRaw`
        INSERT INTO notification_reads (tenant_id, notification_id, user_id)
        SELECT n.tenant_id, n.id, ${auth.user.id}::uuid FROM notifications n
        WHERE ${this.visible(auth, mute)} ${ids?.length ? Prisma.sql`AND n.id = ANY(${ids}::uuid[])` : Prisma.empty}
        ON CONFLICT DO NOTHING`;
      return { marked: n };
    });
  }
}

const today = Prisma.sql`(now() AT TIME ZONE t.timezone)::date`;
const ins = Prisma.sql`INSERT INTO notifications (tenant_id, outlet_id, kind, severity, title, body, href, perm, dedupe_key, created_at)`;
const qty = (e: Prisma.Sql) => Prisma.sql`trim(trailing '.' from trim(trailing '0' from to_char(${e}, 'FM999999990.999')))`;

/** One INSERT … SELECT per kind, over every active business; ON CONFLICT keeps each fact to one notification. */
const SCANS: Prisma.Sql[] = [
  // a guest ordered from a table QR and the order waits for payment at the till
  Prisma.sql`${ins}
    SELECT o.tenant_id, o.outlet_id, 'order_new', 'info', 'Pesanan QR menunggu bayar',
           'Pesanan ' || o.code || COALESCE(' · Meja ' || o.table_label, '') || ' · ' || tos_rp(o.total), '/app/orders?q=' || o.code, 'sales.read',
           'order:' || o.id, o.created_at
    FROM orders o JOIN tenants t ON t.id = o.tenant_id AND t.status = 'active'
    WHERE o.channel = 'self_order' AND o.payment_status = 'unpaid' AND o.cancelled_at IS NULL AND o.created_at > now() - interval '1 day'
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // at or under the restock point (once a day per item and location)
  Prisma.sql`${ins}
    SELECT rr.tenant_id, sl.outlet_id, 'low_stock', CASE WHEN sb.qty <= 0 THEN 'critical' ELSE 'warning' END, 'Stok menipis: ' || i.name,
           'Sisa ' || ${qty(Prisma.sql`sb.qty`)} || ' ' || i.base_unit || ' di ' || sl.name || ' (batas ' || ${qty(Prisma.sql`rr.reorder_point`)} || ')', '/app/stock', 'inventory.read',
           'low:' || rr.item_id || ':' || rr.location_id || ':' || ${today}, now()
    FROM reorder_rules rr
    JOIN stock_balances sb ON sb.location_id = rr.location_id AND sb.item_id = rr.item_id
    JOIN inventory_items i ON i.id = rr.item_id AND i.status = 'active'
    JOIN stock_locations sl ON sl.id = rr.location_id
    JOIN tenants t ON t.id = rr.tenant_id AND t.status = 'active'
    WHERE sb.qty <= rr.reorder_point
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // batches expiring within 3 days, and again once expired
  Prisma.sql`${ins}
    SELECT b.tenant_id, sl.outlet_id, 'expiring', CASE WHEN b.expires_on < ${today} THEN 'critical' ELSE 'warning' END,
           CASE WHEN b.expires_on < ${today} THEN 'Kedaluwarsa: ' ELSE 'Hampir kedaluwarsa: ' END || i.name,
           'Batch ' || COALESCE(b.code, '-') || ' · sisa ' || ${qty(Prisma.sql`b.qty_remaining`)} || ' ' || i.base_unit || ' · ' || to_char(b.expires_on, 'DD-MM-YYYY') || ' · ' || sl.name,
           '/app/stock', 'inventory.read', 'exp:' || b.id || CASE WHEN b.expires_on < ${today} THEN ':over' ELSE '' END, now()
    FROM stock_batches b
    JOIN inventory_items i ON i.id = b.item_id
    JOIN stock_locations sl ON sl.id = b.location_id
    JOIN tenants t ON t.id = b.tenant_id AND t.status = 'active'
    WHERE b.qty_remaining > 0 AND b.expires_on IS NOT NULL AND b.expires_on <= ${today} + 3
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // purchase orders waiting for approval (again if submitted again)
  Prisma.sql`${ins}
    SELECT po.tenant_id, sl.outlet_id, 'po_approval', 'info', 'PO menunggu persetujuan',
           po.number || ' · ' || s.name || ' · ' || tos_rp(po.total), '/app/purchasing?id=' || po.id, 'purchasing.approve',
           'po:' || po.id || ':' || to_char(po.submitted_at, 'YYYYMMDDHH24MISS'), COALESCE(po.submitted_at, now())
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    LEFT JOIN stock_locations sl ON sl.id = po.location_id
    JOIN tenants t ON t.id = po.tenant_id AND t.status = 'active'
    WHERE po.status = 'submitted' AND po.submitted_at IS NOT NULL
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // supplier bills due within 3 days, and again when overdue
  Prisma.sql`${ins}
    SELECT b.tenant_id, NULL, 'bill_due', CASE WHEN b.due_on < ${today} THEN 'critical' ELSE 'warning' END,
           CASE WHEN b.due_on < ${today} THEN 'Tagihan lewat jatuh tempo' ELSE 'Tagihan segera jatuh tempo' END,
           s.name || ' · No. ' || b.number || ' · sisa ' || tos_rp(b.total - b.paid - b.credited) || ' · jatuh tempo ' || to_char(b.due_on, 'DD-MM-YYYY'),
           '/app/purchasing/bills', 'purchasing.read', 'bill:' || b.id || CASE WHEN b.due_on < ${today} THEN ':over' ELSE ':due' END, now()
    FROM supplier_bills b
    JOIN suppliers s ON s.id = b.supplier_id
    JOIN tenants t ON t.id = b.tenant_id AND t.status = 'active'
    WHERE b.status IN ('open', 'partially_paid') AND b.due_on IS NOT NULL AND b.due_on <= ${today} + 3 AND b.total - b.paid - b.credited > 0
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // every refund
  Prisma.sql`${ins}
    SELECT r.tenant_id, o.outlet_id, 'refund', 'warning', 'Refund ' || tos_rp(r.amount),
           'Pesanan #' || o.number || ' · ' || r.reason || COALESCE(' · oleh ' || u.name, ''), '/app/orders?q=' || o.code, 'sales.read',
           'refund:' || r.id, r.created_at
    FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by
    JOIN tenants t ON t.id = r.tenant_id AND t.status = 'active'
    WHERE r.created_at > now() - interval '1 day'
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // a drawer counted short or over
  Prisma.sql`${ins}
    SELECT c.tenant_id, c.outlet_id, 'suspicious', CASE WHEN abs(c.variance) >= 50000 THEN 'critical' ELSE 'warning' END,
           'Selisih laci ' || CASE WHEN c.variance < 0 THEN 'kurang ' ELSE 'lebih ' END || tos_rp(abs(c.variance)),
           d.name || COALESCE(' · ' || u.name, '') || COALESCE(' · "' || c.close_note || '"', ''), '/app/finance/cash', 'cash.manage',
           'drawer:' || c.id, c.closed_at
    FROM cash_sessions c JOIN devices d ON d.id = c.device_id LEFT JOIN users u ON u.id = c.closed_by
    JOIN tenants t ON t.id = c.tenant_id AND t.status = 'active'
    WHERE c.status = 'closed' AND c.variance <> 0 AND c.closed_at > now() - interval '1 day'
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // one person cancelled 3 or more orders on one business day
  Prisma.sql`${ins}
    SELECT o.tenant_id, o.outlet_id, 'suspicious', 'warning', 'Banyak pembatalan oleh ' || COALESCE(u.name, 'seseorang'),
           count(*) || ' pesanan dibatalkan pada ' || to_char(o.business_date, 'DD-MM-YYYY'), '/app/audit', 'audit.read',
           'voids:' || o.cancelled_by || ':' || o.outlet_id || ':' || o.business_date, now()
    FROM orders o LEFT JOIN users u ON u.id = o.cancelled_by
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'active'
    WHERE o.cancelled_at > now() - interval '1 day' AND o.cancelled_by IS NOT NULL AND o.channel = 'pos'
    GROUP BY o.tenant_id, o.outlet_id, o.cancelled_by, u.name, o.business_date
    HAVING count(*) >= 3
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // an offline sale the server flagged (price changed, unknown discount, …)
  Prisma.sql`${ins}
    SELECT o.tenant_id, o.outlet_id, 'sync_failed', 'warning', 'Transaksi offline perlu ditinjau',
           COALESCE(o.offline_ref, '#' || o.number) || ' · ' || tos_rp(o.total) || ' · ' || array_to_string(o.sync_flags, ', '), '/app/orders?offline=flagged', 'sales.review',
           'sync:' || o.id, COALESCE(o.synced_at, now())
    FROM orders o JOIN tenants t ON t.id = o.tenant_id AND t.status = 'active'
    WHERE cardinality(o.sync_flags) > 0 AND o.sync_reviewed_at IS NULL AND o.synced_at > now() - interval '7 days'
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
  // yesterday in one line, from 07:00 local time
  Prisma.sql`${ins}
    SELECT t.id, NULL, 'daily_summary', 'info', 'Ringkasan ' || to_char(${today} - 1, 'DD-MM-YYYY'),
           count(o.id) || ' pesanan · ' || tos_rp(COALESCE(sum(o.total - o.refunded_total), 0)::bigint) || ' (termasuk pajak & service, setelah refund)',
           '/app', 'insight.read', 'summary:' || (${today} - 1), now()
    FROM tenants t
    JOIN orders o ON o.tenant_id = t.id AND o.business_date = ${today} - 1 AND o.payment_status IN ('paid', 'partially_refunded', 'refunded')
    WHERE t.status = 'active' AND (now() AT TIME ZONE t.timezone)::time >= time '07:00'
    GROUP BY t.id, t.timezone
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
];
