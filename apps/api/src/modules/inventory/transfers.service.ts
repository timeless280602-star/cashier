import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@tenant-os/db';
import { enteredToMilli } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { InventoryService } from './inventory.service';
import { StockLedger, dec3, dec4, milli, num } from './ledger.service';

type Status = 'requested' | 'approved' | 'sent' | 'received' | 'cancelled';
const has = (a: TenantAuth, p: string) => a.tenant.permissions.includes(p);

/**
 * Stock moving between locations: requested → approved → sent (leaves the source at its average cost)
 * → received (arrives at the destination at that same cost). Anything that went missing on the way is
 * written off as transfer loss.
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly inv: InventoryService,
    private readonly ledger: StockLedger,
    private readonly audit: AuditService,
  ) {}

  async list(tx: Tx, auth: TenantAuth, f: { status?: string; locationId?: string }) {
    const locs = await this.inv.locations(tx, auth, { includeArchived: true });
    const ids = locs.map((l) => l.id);
    const rows = await tx.stockTransfer.findMany({
      where: {
        OR: [{ fromLocationId: { in: ids } }, { toLocationId: { in: ids } }],
        ...(f.status === 'open'
          ? { status: { in: ['requested', 'approved', 'sent'] } }
          : f.status
            ? { status: f.status as Status }
            : {}),
        ...(f.locationId ? { OR: [{ fromLocationId: f.locationId }, { toLocationId: f.locationId }] } : {}),
      },
      orderBy: { requestedAt: 'desc' },
      take: 100,
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    return this.out(tx, auth, rows, locs);
  }

  async get(tx: Tx, auth: TenantAuth, id: string) {
    const t = await tx.stockTransfer.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    if (!t) throw notFound('Transfer');
    const locs = await this.inv.locations(tx, auth, { includeArchived: true });
    if (!locs.some((l) => l.id === t.fromLocationId || l.id === t.toLocationId)) throw notFound('Transfer');
    return (await this.out(tx, auth, [t], locs))[0]!;
  }

  private async out(
    tx: Tx,
    auth: TenantAuth,
    rows: Prisma.StockTransferGetPayload<{ include: { lines: true } }>[],
    locs: { id: string; name: string }[],
  ) {
    const items = await this.ledger.items(
      tx,
      rows.flatMap((r) => r.lines.map((l) => l.itemId)),
    );
    const users = await this.inv.userNames(
      tx,
      rows.flatMap((r) =>
        [r.requestedBy, r.approvedBy, r.sentBy, r.receivedBy, r.cancelledBy].filter((x): x is string => !!x),
      ),
    );
    const name = (id: string) => locs.find((l) => l.id === id)?.name ?? '—';
    const mine = new Set(locs.map((l) => l.id));
    return rows.map((t) => ({
      id: t.id,
      number: t.number,
      code: `TRF-${String(t.number).padStart(4, '0')}`,
      status: t.status,
      from: { id: t.fromLocationId, name: name(t.fromLocationId) },
      to: { id: t.toLocationId, name: name(t.toLocationId) },
      note: t.note,
      requestedBy: users.get(t.requestedBy) ?? null,
      requestedAt: t.requestedAt,
      approvedBy: t.approvedBy ? (users.get(t.approvedBy) ?? null) : null,
      approvedAt: t.approvedAt,
      sentBy: t.sentBy ? (users.get(t.sentBy) ?? null) : null,
      sentAt: t.sentAt,
      receivedBy: t.receivedBy ? (users.get(t.receivedBy) ?? null) : null,
      receivedAt: t.receivedAt,
      cancelledAt: t.cancelledAt,
      cancelReason: t.cancelReason,
      value: t.lines.reduce((a, l) => a + Math.round(num(l.qtySent ?? l.qtyRequested) * num(l.unitCost)), 0),
      lines: t.lines.map((l) => ({
        id: l.id,
        item: {
          id: l.itemId,
          name: items.get(l.itemId)?.name ?? '—',
          unit: items.get(l.itemId)?.baseUnit ?? '',
        },
        qtyRequested: num(l.qtyRequested),
        qtySent: l.qtySent === null ? null : num(l.qtySent),
        qtyReceived: l.qtyReceived === null ? null : num(l.qtyReceived),
        unitCost: l.unitCost === null ? null : num(l.unitCost),
        batches: l.batches,
      })),
      can: {
        approve: t.status === 'requested' && has(auth, 'inventory.approve') && mine.has(t.fromLocationId),
        send:
          (t.status === 'approved' || (t.status === 'requested' && has(auth, 'inventory.approve'))) &&
          has(auth, 'inventory.transfer') &&
          mine.has(t.fromLocationId),
        receive: t.status === 'sent' && has(auth, 'inventory.transfer') && mine.has(t.toLocationId),
        cancel:
          (t.status === 'requested' || t.status === 'approved') &&
          (t.requestedBy === auth.user.id || has(auth, 'inventory.approve')),
      },
    }));
  }

  async create(
    tx: Tx,
    auth: TenantAuth,
    body: {
      fromLocationId: string;
      toLocationId: string;
      note?: string | null;
      lines: { itemId: string; qty: number; unit?: string | null }[];
    },
    ip?: string,
  ) {
    const locs = await this.inv.locations(tx, auth);
    const from = await tx.stockLocation.findUnique({ where: { id: body.fromLocationId } });
    const to = await tx.stockLocation.findUnique({ where: { id: body.toLocationId } });
    if (!from || !to || from.status !== 'active' || to.status !== 'active') throw notFound('Lokasi stok');
    // a request can come from either end: the outlet asking the warehouse, or the warehouse pushing stock
    if (!locs.some((l) => l.id === from.id || l.id === to.id))
      throw forbidden('Lokasi stok di luar akses Anda');
    const items = await this.inv.loadItems(
      tx,
      body.lines.map((l) => l.itemId),
    );
    const lines = body.lines.map((l, position) => {
      const it = items.get(l.itemId)!;
      const q = enteredToMilli(l.qty, l.unit, it.baseUnit, it.units);
      if (q === null || q <= 0)
        throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${l.unit}" tidak dikenal`, {
          lineIndex: position,
        });
      return { position, itemId: it.id, qtyRequested: dec3(q) };
    });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'transfer-no:' + auth.tenant.id}))`;
    const [{ next }] = await tx.$queryRaw<
      { next: number }[]
    >`SELECT COALESCE(MAX(number), 0)::int + 1 AS next FROM stock_transfers`;
    const t = await tx.stockTransfer.create({
      data: {
        tenantId: auth.tenant.id,
        number: next!,
        fromLocationId: from.id,
        toLocationId: to.id,
        note: body.note ?? null,
        requestedBy: auth.user.id,
        lines: { create: lines },
      },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.transfer_requested',
      entityType: 'stock_transfer',
      entityId: t.id,
      data: { number: t.number, from: from.id, to: to.id, lines: lines.length },
      ip,
    });
    return this.get(tx, auth, t.id);
  }

  private async lock(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.stockTransfer.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    if (!t) throw notFound('Transfer');
    const locs = await this.inv.locations(tx, auth, { includeArchived: true });
    return { t, mine: new Set(locs.map((l) => l.id)) };
  }

  async approve(tx: Tx, auth: TenantAuth, id: string, ip?: string) {
    const { t, mine } = await this.lock(tx, auth, id);
    if (!mine.has(t.fromLocationId)) throw forbidden('Hanya lokasi asal yang menyetujui transfer');
    if (t.status === 'approved') return this.get(tx, auth, id);
    if (t.status !== 'requested')
      throw conflict('INVALID_TRANSITION', 'Transfer ini tidak menunggu persetujuan');
    await tx.stockTransfer.update({
      where: { id },
      data: { status: 'approved', approvedBy: auth.user.id, approvedAt: new Date() },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.transfer_approved',
      entityType: 'stock_transfer',
      entityId: id,
      ip,
    });
    return this.get(tx, auth, id);
  }

  /** Stock leaves the source. A requested transfer can be approved and sent in one step by an approver. */
  async send(
    tx: Tx,
    auth: TenantAuth,
    id: string,
    body: { lines: { lineId: string; qty: number }[]; note?: string | null },
    ip?: string,
  ) {
    const { t, mine } = await this.lock(tx, auth, id);
    if (!mine.has(t.fromLocationId)) throw forbidden('Hanya lokasi asal yang mengirim transfer');
    if (t.status === 'sent' || t.status === 'received') return this.get(tx, auth, id);
    const selfApprove = t.status === 'requested' && auth.tenant.permissions.includes('inventory.approve');
    if (t.status !== 'approved' && !selfApprove)
      throw conflict('TRANSFER_NOT_APPROVED', 'Transfer harus disetujui dulu');
    const qty = new Map(body.lines.map((l) => [l.lineId, Math.round(l.qty * 1000)]));
    for (const id2 of qty.keys())
      if (!t.lines.some((l) => l.id === id2))
        throw badRequest('UNKNOWN_LINE', 'Baris transfer tidak dikenal');
    const items = await this.ledger.items(
      tx,
      t.lines.map((l) => l.itemId),
    );
    const sorted = [...t.lines].sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
    if (sorted.every((l) => (qty.get(l.id) ?? milli(l.qtyRequested)) === 0))
      throw badRequest('NOTHING_TO_SEND', 'Isi minimal satu jumlah kirim');
    for (const l of sorted) {
      const q = qty.get(l.id) ?? milli(l.qtyRequested);
      if (q === 0) {
        await tx.stockTransferLine.update({
          where: { id: l.id },
          data: { qtySent: dec3(0), unitCost: dec4(0) },
        });
        continue;
      }
      const it = items.get(l.itemId)!;
      const mv = await this.ledger.move(tx, {
        tenantId: auth.tenant.id,
        locationId: t.fromLocationId,
        item: it,
        kind: 'transfer_out',
        qtyMilli: -q,
        source: { type: 'transfer', id: t.id, line: l.position },
        note: `TRF-${String(t.number).padStart(4, '0')}`,
        createdBy: auth.user.id,
      });
      await tx.stockTransferLine.update({
        where: { id: l.id },
        data: {
          qtySent: dec3(q),
          unitCost: dec4(mv.unitCost),
          batches: mv.batches.length
            ? (mv.batches.map((b) => ({
                code: b.code,
                expiresOn: b.expiresOn,
                qty: b.qtyMilli / 1000,
              })) as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
    }
    const now = new Date();
    await tx.stockTransfer.update({
      where: { id },
      data: {
        status: 'sent',
        sentBy: auth.user.id,
        sentAt: now,
        ...(selfApprove ? { approvedBy: auth.user.id, approvedAt: now } : {}),
        ...(body.note ? { note: [t.note, body.note].filter(Boolean).join('\n') } : {}),
      },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.transfer_sent',
      entityType: 'stock_transfer',
      entityId: id,
      data: { selfApproved: selfApprove },
      ip,
    });
    return this.get(tx, auth, id);
  }

  async receive(
    tx: Tx,
    auth: TenantAuth,
    id: string,
    body: { lines: { lineId: string; qty: number }[]; note?: string | null },
    ip?: string,
  ) {
    const { t, mine } = await this.lock(tx, auth, id);
    if (!mine.has(t.toLocationId)) throw forbidden('Hanya lokasi tujuan yang menerima transfer');
    if (t.status === 'received') return this.get(tx, auth, id);
    if (t.status !== 'sent') throw conflict('TRANSFER_NOT_SENT', 'Barang belum dikirim');
    const qty = new Map(body.lines.map((l) => [l.lineId, Math.round(l.qty * 1000)]));
    const items = await this.ledger.items(
      tx,
      t.lines.map((l) => l.itemId),
    );
    const sorted = [...t.lines].sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
    let loss = 0;
    for (const l of sorted) {
      const sent = milli(l.qtySent);
      const q = qty.get(l.id) ?? sent;
      if (q > sent)
        throw badRequest(
          'RECEIVED_MORE_THAN_SENT',
          `${items.get(l.itemId)?.name}: diterima melebihi yang dikirim`,
        );
      await tx.stockTransferLine.update({ where: { id: l.id }, data: { qtyReceived: dec3(q) } });
      const unitCost = num(l.unitCost);
      if (q > 0) {
        // recreate the source lots at the destination, earliest expiry first, for what actually arrived
        const src = (l.batches as { code: string; expiresOn: string | null; qty: number }[] | null) ?? [];
        let left = q;
        const split = src.map((b) => {
          const take = Math.min(Math.round(b.qty * 1000), left);
          left -= take;
          return { code: b.code, expiresOn: b.expiresOn, qtyMilli: take };
        });
        await this.ledger.move(tx, {
          tenantId: auth.tenant.id,
          locationId: t.toLocationId,
          item: items.get(l.itemId)!,
          kind: 'transfer_in',
          qtyMilli: q,
          unitCost,
          source: { type: 'transfer', id: t.id, line: l.position },
          batchSplit: split.filter((s) => s.qtyMilli > 0).length
            ? split.filter((s) => s.qtyMilli > 0)
            : undefined,
          note: `TRF-${String(t.number).padStart(4, '0')}`,
          createdBy: auth.user.id,
        });
      }
      if (sent > q) {
        const v = Math.round(((sent - q) / 1000) * unitCost);
        loss += v;
        await tx.wasteRecord.create({
          data: {
            tenantId: auth.tenant.id,
            locationId: t.toLocationId,
            itemId: l.itemId,
            qty: dec3(sent - q),
            value: BigInt(v),
            reason: 'transfer_loss',
            note: body.note ?? null,
            sourceType: 'transfer',
            sourceId: t.id,
            createdBy: auth.user.id,
          },
        });
      }
    }
    await tx.stockTransfer.update({
      where: { id },
      data: {
        status: 'received',
        receivedBy: auth.user.id,
        receivedAt: new Date(),
        ...(body.note ? { note: [t.note, body.note].filter(Boolean).join('\n') } : {}),
      },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.transfer_received',
      entityType: 'stock_transfer',
      entityId: id,
      data: { loss },
      ip,
    });
    await tx.outboxEvent.create({
      data: {
        tenantId: auth.tenant.id,
        type: 'stock.transferred',
        aggregateId: id,
        payload: { from: t.fromLocationId, to: t.toLocationId, loss },
      },
    });
    return this.get(tx, auth, id);
  }

  async cancel(tx: Tx, auth: TenantAuth, id: string, reason: string, ip?: string) {
    const { t, mine } = await this.lock(tx, auth, id);
    if (!mine.has(t.fromLocationId) && !mine.has(t.toLocationId)) throw notFound('Transfer');
    if (t.status === 'cancelled') return this.get(tx, auth, id);
    if (t.status !== 'requested' && t.status !== 'approved')
      throw conflict('TRANSFER_ALREADY_SENT', 'Barang sudah dikirim, tidak bisa dibatalkan');
    if (t.requestedBy !== auth.user.id && !auth.tenant.permissions.includes('inventory.approve'))
      throw forbidden('Hanya peminta atau penyetuju yang bisa membatalkan');
    await tx.stockTransfer.update({
      where: { id },
      data: { status: 'cancelled', cancelledBy: auth.user.id, cancelledAt: new Date(), cancelReason: reason },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.transfer_cancelled',
      entityType: 'stock_transfer',
      entityId: id,
      data: { reason },
      ip,
    });
    return this.get(tx, auth, id);
  }
}
