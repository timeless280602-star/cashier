import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoReceiveInput, PurchaseOrderInput, PurchaseReturnInput, SupplierInput } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { enteredToMilli, toMilli } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { InventoryService, type ResolvedReceiptLine } from '../inventory/inventory.service';
import { StockLedger, dec3, milli, num } from '../inventory/ledger.service';
import { docNo, PayablesService } from './payables.service';
import { Journals } from './journal.service';

const has = (a: TenantAuth, p: string) => a.tenant.permissions.includes(p);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const PO_LABEL: Record<string, string> = {
  draft: 'Draf',
  submitted: 'Menunggu persetujuan',
  approved: 'Disetujui',
  partially_received: 'Diterima sebagian',
  received: 'Diterima lengkap',
  closed: 'Ditutup',
  cancelled: 'Dibatalkan',
};

/** Suppliers, purchase orders (which never move stock), receipts against them, and purchase returns. */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly inv: InventoryService,
    private readonly ledger: StockLedger,
    private readonly payables: PayablesService,
    private readonly journals: Journals,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ suppliers

  async suppliers(tx: Tx, tenantId: string, f: { status?: string; q?: string }) {
    const rows = await tx.supplier.findMany({
      where: {
        ...(f.status === 'all' ? {} : { status: (f.status as 'active' | 'archived') ?? 'active' }),
        ...(f.q ? { name: { contains: f.q, mode: 'insensitive' } } : {}),
      },
      orderBy: { name: 'asc' },
    });
    const today = await this.payables.today(tx, tenantId);
    const open = await tx.$queryRaw<{ supplier_id: string; open: bigint; overdue: bigint; bills: bigint }[]>`
      SELECT supplier_id, SUM(total - paid - credited) AS open,
             COALESCE(SUM(total - paid - credited) FILTER (WHERE due_on < ${asDate(today)}::date), 0) AS overdue, COUNT(*) AS bills
      FROM supplier_bills WHERE status IN ('open', 'partially_paid') GROUP BY supplier_id`;
    const spend = await tx.$queryRaw<{ supplier_id: string; total: bigint; last_at: Date }[]>`
      SELECT supplier_id, SUM(total) AS total, MAX(created_at) AS last_at FROM goods_receipts
      WHERE supplier_id IS NOT NULL AND created_at > now() - interval '90 days' GROUP BY supplier_id`;
    const items = await tx.supplierItem.groupBy({ by: ['supplierId'], _count: { _all: true } });
    return rows.map((s) => {
      const o = open.find((x) => x.supplier_id === s.id);
      const sp = spend.find((x) => x.supplier_id === s.id);
      return {
        ...this.supplierOut(s),
        openBalance: Number(o?.open ?? 0),
        overdue: Number(o?.overdue ?? 0),
        openBills: Number(o?.bills ?? 0),
        spend90d: Number(sp?.total ?? 0),
        lastDeliveryAt: sp?.last_at ?? null,
        items: items.find((i) => i.supplierId === s.id)?._count._all ?? 0,
      };
    });
  }

  supplierOut(s: {
    id: string;
    name: string;
    contactName: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    paymentTermsDays: number;
    taxId: string | null;
    bankAccount: string | null;
    note: string | null;
    status: string;
  }) {
    return {
      id: s.id,
      name: s.name,
      contactName: s.contactName,
      phone: s.phone,
      email: s.email,
      address: s.address,
      paymentTermsDays: s.paymentTermsDays,
      taxId: s.taxId,
      bankAccount: s.bankAccount,
      note: s.note,
      status: s.status,
    };
  }

  async supplier(tx: Tx, id: string) {
    const s = await tx.supplier.findUnique({ where: { id } });
    if (!s) throw notFound('Pemasok');
    const items = await tx.supplierItem.findMany({ where: { supplierId: id } });
    const info = await this.ledger.items(tx, items.map((i) => i.itemId));
    // price history: what this supplier delivered, newest first
    const history = await tx.$queryRaw<{ item_id: string; created_at: Date; unit_name: string; unit_qty: Prisma.Decimal; value: bigint; qty: Prisma.Decimal }[]>`
      SELECT l.item_id, g.created_at, l.unit_name, l.unit_qty, l.value, l.qty FROM goods_receipt_lines l
      JOIN goods_receipts g ON g.id = l.receipt_id
      WHERE g.supplier_id = ${id}::uuid ORDER BY g.created_at DESC LIMIT 200`;
    return {
      ...this.supplierOut(s),
      items: items
        .map((i) => {
          const h = history.filter((x) => x.item_id === i.itemId).slice(0, 6);
          return {
            itemId: i.itemId,
            name: info.get(i.itemId)?.name ?? '—',
            baseUnit: info.get(i.itemId)?.baseUnit ?? '',
            supplierSku: i.supplierSku,
            unitName: i.unitName,
            unitFactor: num(i.unitFactor),
            lastPrice: i.lastPrice === null ? null : Number(i.lastPrice),
            lastPriceAt: i.lastPriceAt,
            history: h.map((x) => ({
              at: x.created_at,
              unitName: x.unit_name,
              unitPrice: Math.round(Number(x.value) / num(x.unit_qty)),
              perBase: Math.round((Number(x.value) / num(x.qty)) * 100) / 100,
            })),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async createSupplier(tx: Tx, auth: TenantAuth, body: SupplierInput, ip?: string) {
    const s = await tx.supplier.create({
      data: {
        tenantId: auth.tenant.id,
        name: body.name,
        contactName: body.contactName ?? null,
        phone: body.phone ?? null,
        email: body.email ?? null,
        address: body.address ?? null,
        paymentTermsDays: body.paymentTermsDays,
        taxId: body.taxId ?? null,
        bankAccount: body.bankAccount ?? null,
        note: body.note ?? null,
      },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.supplier_created', entityType: 'supplier', entityId: s.id, data: { name: s.name }, ip });
    return this.supplierOut(s);
  }

  async updateSupplier(tx: Tx, auth: TenantAuth, id: string, body: Partial<SupplierInput> & { status?: 'active' | 'archived' }, ip?: string) {
    const cur = await tx.supplier.findUnique({ where: { id } });
    if (!cur) throw notFound('Pemasok');
    const s = await tx.supplier.update({ where: { id }, data: body });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.supplier_updated', entityType: 'supplier', entityId: id, data: body, ip });
    return this.supplierOut(s);
  }

  async setSupplierItem(tx: Tx, auth: TenantAuth, supplierId: string, body: { itemId: string; supplierSku?: string | null; unit?: string | null; lastPrice?: number | null }) {
    if (!(await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true } }))) throw notFound('Pemasok');
    const it = (await this.inv.loadItems(tx, [body.itemId])).get(body.itemId)!;
    const m = enteredToMilli(1, body.unit, it.baseUnit, it.units);
    if (m === null) throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${body.unit}" tidak dikenal`);
    const data = {
      supplierSku: body.supplierSku ?? null,
      unitName: body.unit || it.baseUnit,
      unitFactor: dec3(m),
      ...(body.lastPrice !== undefined ? { lastPrice: body.lastPrice === null ? null : BigInt(body.lastPrice), lastPriceAt: body.lastPrice === null ? null : new Date() } : {}),
    };
    await tx.supplierItem.upsert({
      where: { supplierId_itemId: { supplierId, itemId: body.itemId } },
      create: { tenantId: auth.tenant.id, supplierId, itemId: body.itemId, ...data },
      update: data,
    });
    return this.supplier(tx, supplierId);
  }

  async removeSupplierItem(tx: Tx, supplierId: string, itemId: string) {
    await tx.supplierItem.deleteMany({ where: { supplierId, itemId } });
    return this.supplier(tx, supplierId);
  }

  // ================================================================ purchase orders

  private async accessibleLocations(tx: Tx, auth: TenantAuth) {
    return new Map((await this.inv.locations(tx, auth, { includeArchived: true })).map((l) => [l.id, l]));
  }

  async orders(tx: Tx, auth: TenantAuth, f: { status?: string; supplierId?: string; locationId?: string }) {
    const locs = await this.accessibleLocations(tx, auth);
    const rows = await tx.purchaseOrder.findMany({
      where: {
        locationId: f.locationId ? f.locationId : { in: [...locs.keys()] },
        ...(f.supplierId ? { supplierId: f.supplierId } : {}),
        ...(f.status === 'open'
          ? { status: { in: ['draft', 'submitted', 'approved', 'partially_received'] } }
          : f.status
            ? { status: f.status as never }
            : {}),
      },
      include: { lines: true },
      orderBy: { number: 'desc' },
      take: 200,
    });
    const suppliers = await this.payables.supplierNames(tx, rows.map((r) => r.supplierId));
    return rows
      .filter((r) => locs.has(r.locationId))
      .map((r) => {
        const ordered = r.lines.reduce((a, l) => a + num(l.unitQty), 0);
        const received = r.lines.reduce((a, l) => a + Math.min(num(l.receivedQty), num(l.unitQty)), 0);
        return {
          id: r.id,
          number: docNo('PO', r.number),
          status: r.status,
          statusLabel: PO_LABEL[r.status],
          supplier: { id: r.supplierId, name: suppliers.get(r.supplierId) ?? '—' },
          location: { id: r.locationId, name: locs.get(r.locationId)?.name ?? '—' },
          expectedOn: r.expectedOn ? ymd(r.expectedOn) : null,
          total: Number(r.total),
          lines: r.lines.length,
          progress: ordered > 0 ? Math.round((received / ordered) * 100) : 0,
          createdAt: r.createdAt,
        };
      });
  }

  async order(tx: Tx, auth: TenantAuth, id: string) {
    const r = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!r) throw notFound('Pesanan pembelian');
    const locs = await this.accessibleLocations(tx, auth);
    const loc = locs.get(r.locationId);
    if (!loc) throw forbidden('Lokasi stok di luar akses Anda');
    const items = await this.ledger.items(tx, r.lines.map((l) => l.itemId));
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: r.supplierId } });
    const receipts = await tx.goodsReceipt.findMany({ where: { purchaseOrderId: id }, include: { lines: true }, orderBy: { createdAt: 'asc' } });
    const bills = await tx.supplierBill.findMany({ where: { sourceType: 'receipt', sourceId: { in: receipts.map((g) => g.id) } } });
    const users = await this.inv.userNames(tx, [r.createdBy, r.submittedBy, r.approvedBy, r.closedBy, ...receipts.map((g) => g.createdBy)].filter((x): x is string => !!x));
    const mine = loc.accessible;
    const open = ['approved', 'partially_received'].includes(r.status);
    return {
      id: r.id,
      number: docNo('PO', r.number),
      status: r.status,
      statusLabel: PO_LABEL[r.status],
      supplier: { ...this.supplierOut(supplier) },
      location: { id: r.locationId, name: loc.name, kind: loc.kind },
      expectedOn: r.expectedOn ? ymd(r.expectedOn) : null,
      note: r.note,
      total: Number(r.total),
      lines: r.lines.map((l) => {
        const ordered = num(l.unitQty);
        const received = num(l.receivedQty);
        return {
          id: l.id,
          itemId: l.itemId,
          name: items.get(l.itemId)?.name ?? '—',
          baseUnit: items.get(l.itemId)?.baseUnit ?? '',
          unitName: l.unitName,
          unitFactor: num(l.unitFactor),
          qty: ordered,
          unitPrice: Number(l.unitPrice),
          value: Number(l.value),
          received,
          remaining: r3(Math.max(ordered - received, 0)),
        };
      }),
      receipts: receipts.map((g) => {
        const bill = bills.find((b) => b.sourceId === g.id);
        return {
          id: g.id,
          createdAt: g.createdAt,
          createdBy: users.get(g.createdBy) ?? null,
          reference: g.reference,
          payment: g.payment,
          total: Number(g.total),
          lines: g.lines.length,
          bill: bill ? { id: bill.id, number: docNo('TGH', bill.number), status: bill.status, dueOn: ymd(bill.dueOn) } : null,
        };
      }),
      history: [
        { at: r.createdAt, by: users.get(r.createdBy) ?? null, label: 'Dibuat' },
        r.submittedAt && { at: r.submittedAt, by: users.get(r.submittedBy!) ?? null, label: 'Diajukan' },
        r.approvedAt && { at: r.approvedAt, by: users.get(r.approvedBy!) ?? null, label: 'Disetujui' },
        r.closedAt && { at: r.closedAt, by: users.get(r.closedBy!) ?? null, label: r.status === 'cancelled' ? `Dibatalkan: ${r.closeReason}` : `Ditutup: ${r.closeReason}` },
      ].filter(Boolean),
      can: {
        edit: mine && ['draft', 'submitted'].includes(r.status) && has(auth, 'purchasing.manage'),
        submit: mine && r.status === 'draft' && has(auth, 'purchasing.manage'),
        approve: mine && r.status === 'submitted' && has(auth, 'purchasing.approve'),
        receive: mine && open && has(auth, 'inventory.receive'),
        close: mine && r.status === 'partially_received' && has(auth, 'purchasing.manage'),
        cancel: mine && ['draft', 'submitted', 'approved'].includes(r.status) && has(auth, 'purchasing.manage'),
      },
    };
  }

  private async resolvePoLines(tx: Tx, body: PurchaseOrderInput) {
    const items = await this.inv.loadItems(tx, body.lines.map((l) => l.itemId));
    return body.lines.map((l, position) => {
      const it = items.get(l.itemId)!;
      const m = enteredToMilli(1, l.unit, it.baseUnit, it.units);
      if (m === null) throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${l.unit}" tidak dikenal`, { lineIndex: position });
      return {
        position,
        itemId: it.id,
        unitName: l.unit || it.baseUnit,
        unitFactor: dec3(m),
        unitQty: new Prisma.Decimal(l.qty.toFixed(3)),
        unitPrice: BigInt(l.unitPrice),
        value: BigInt(Math.round(l.qty * l.unitPrice)),
      };
    });
  }

  private async checkHeader(tx: Tx, auth: TenantAuth, body: PurchaseOrderInput) {
    const s = await tx.supplier.findUnique({ where: { id: body.supplierId } });
    if (!s || s.status !== 'active') throw badRequest('UNKNOWN_SUPPLIER', 'Pilih pemasok yang aktif');
    await this.inv.location(tx, auth, body.locationId);
  }

  async createOrder(tx: Tx, auth: TenantAuth, body: PurchaseOrderInput, ip?: string) {
    await this.checkHeader(tx, auth, body);
    const lines = await this.resolvePoLines(tx, body);
    const number = await this.journals.nextNumber(tx, auth.tenant.id, 'po');
    const po = await tx.purchaseOrder.create({
      data: {
        tenantId: auth.tenant.id,
        number,
        supplierId: body.supplierId,
        locationId: body.locationId,
        expectedOn: body.expectedOn ? asDate(body.expectedOn) : null,
        note: body.note ?? null,
        total: lines.reduce((a, l) => a + l.value, 0n),
        createdBy: auth.user.id,
        lines: { create: lines },
      },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.po_created', entityType: 'purchase_order', entityId: po.id, data: { number, total: Number(po.total), lines: lines.length }, ip });
    if (body.submit) return this.submit(tx, auth, po.id, ip);
    return this.order(tx, auth, po.id);
  }

  private async lockOrder(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!po) throw notFound('Pesanan pembelian');
    await this.inv.location(tx, auth, po.locationId);
    return po;
  }

  async updateOrder(tx: Tx, auth: TenantAuth, id: string, body: PurchaseOrderInput, ip?: string) {
    const po = await this.lockOrder(tx, auth, id);
    if (!['draft', 'submitted'].includes(po.status)) throw conflict('PO_LOCKED', 'PO yang sudah disetujui tidak bisa diubah');
    await this.checkHeader(tx, auth, body);
    const lines = await this.resolvePoLines(tx, body);
    await tx.purchaseOrderLine.deleteMany({ where: { orderId: id } });
    await tx.purchaseOrder.update({
      where: { id },
      data: {
        supplierId: body.supplierId,
        locationId: body.locationId,
        expectedOn: body.expectedOn ? asDate(body.expectedOn) : null,
        note: body.note ?? null,
        total: lines.reduce((a, l) => a + l.value, 0n),
        // a changed order goes back to draft and needs approval again
        status: 'draft',
        submittedAt: null,
        submittedBy: null,
        lines: { create: lines },
      },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.po_updated', entityType: 'purchase_order', entityId: id, data: { lines: lines.length }, ip });
    if (body.submit) return this.submit(tx, auth, id, ip);
    return this.order(tx, auth, id);
  }

  /** Sends a draft for approval; an author who may approve approves it at once. */
  async submit(tx: Tx, auth: TenantAuth, id: string, ip?: string) {
    const po = await this.lockOrder(tx, auth, id);
    if (po.status !== 'draft') return this.order(tx, auth, id);
    const now = new Date();
    const auto = has(auth, 'purchasing.approve');
    await tx.purchaseOrder.update({
      where: { id },
      data: { status: auto ? 'approved' : 'submitted', submittedAt: now, submittedBy: auth.user.id, ...(auto ? { approvedAt: now, approvedBy: auth.user.id } : {}) },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: auto ? 'purchasing.po_approved' : 'purchasing.po_submitted', entityType: 'purchase_order', entityId: id, data: { number: po.number, auto }, ip });
    return this.order(tx, auth, id);
  }

  async approve(tx: Tx, auth: TenantAuth, id: string, ip?: string) {
    const po = await this.lockOrder(tx, auth, id);
    if (po.status === 'approved') return this.order(tx, auth, id);
    if (po.status !== 'submitted') throw conflict('PO_NOT_SUBMITTED', 'PO belum diajukan');
    await tx.purchaseOrder.update({ where: { id }, data: { status: 'approved', approvedAt: new Date(), approvedBy: auth.user.id } });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.po_approved', entityType: 'purchase_order', entityId: id, data: { number: po.number }, ip });
    return this.order(tx, auth, id);
  }

  async cancel(tx: Tx, auth: TenantAuth, id: string, reason: string, ip?: string) {
    const po = await this.lockOrder(tx, auth, id);
    if (po.status === 'cancelled') return this.order(tx, auth, id);
    if (!['draft', 'submitted', 'approved'].includes(po.status))
      throw conflict('PO_HAS_RECEIPTS', 'PO yang sudah ada penerimaannya tidak bisa dibatalkan; tutup saja sisanya');
    await tx.purchaseOrder.update({ where: { id }, data: { status: 'cancelled', closedAt: new Date(), closedBy: auth.user.id, closeReason: reason } });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.po_cancelled', entityType: 'purchase_order', entityId: id, data: { number: po.number, reason }, ip });
    return this.order(tx, auth, id);
  }

  /** The rest of a partly delivered order will not come. */
  async close(tx: Tx, auth: TenantAuth, id: string, reason: string, ip?: string) {
    const po = await this.lockOrder(tx, auth, id);
    if (po.status === 'closed') return this.order(tx, auth, id);
    if (po.status !== 'partially_received') throw conflict('PO_NOT_PARTIAL', 'Hanya PO yang diterima sebagian yang bisa ditutup');
    await tx.purchaseOrder.update({ where: { id }, data: { status: 'closed', closedAt: new Date(), closedBy: auth.user.id, closeReason: reason } });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.po_closed', entityType: 'purchase_order', entityId: id, data: { number: po.number, reason }, ip });
    return this.order(tx, auth, id);
  }

  /**
   * Goods arriving against an approved order, possibly part of it. Stock goes up by what arrived, at the
   * invoiced price; more than what is still open on a line is refused.
   */
  async receive(tx: Tx, auth: TenantAuth, id: string, body: PoReceiveInput, ip?: string) {
    const prior = await tx.goodsReceipt.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: body.clientRef } } });
    if (prior) return { receipt: { id: prior.id, total: Number(prior.total), replayed: true, priceChanges: [], bill: null }, order: await this.order(tx, auth, id) };
    const po = await this.lockOrder(tx, auth, id);
    if (!['approved', 'partially_received'].includes(po.status))
      throw conflict('PO_NOT_OPEN', po.status === 'submitted' || po.status === 'draft' ? 'PO belum disetujui' : 'PO sudah selesai atau dibatalkan');
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: po.supplierId } });
    const items = await this.inv.loadItems(tx, po.lines.map((l) => l.itemId));
    if (new Set(body.lines.map((l) => l.poLineId)).size !== body.lines.length) throw badRequest('DUPLICATE_LINE', 'Satu baris PO cukup sekali');

    const lines: ResolvedReceiptLine[] = body.lines.map((x, i) => {
      const pl = po.lines.find((l) => l.id === x.poLineId);
      if (!pl) throw badRequest('UNKNOWN_PO_LINE', 'Baris tidak ada di PO ini', { lineIndex: i });
      const it = items.get(pl.itemId)!;
      const remaining = toMilli(num(pl.unitQty)) - toMilli(num(pl.receivedQty));
      if (toMilli(x.qty) > remaining)
        throw conflict('OVER_RECEIPT', `${it.name}: diterima ${x.qty} ${pl.unitName}, sisa PO hanya ${remaining / 1000} ${pl.unitName}`);
      const unitPrice = x.unitPrice ?? Number(pl.unitPrice);
      return {
        it,
        position: pl.position,
        qMilli: Math.round(x.qty * milli(pl.unitFactor)),
        unitName: pl.unitName,
        unitQty: x.qty,
        unitPrice,
        value: Math.round(x.qty * unitPrice),
        batchCode: x.batchCode ?? null,
        expiresOn: x.expiresOn ?? null,
        poLineId: pl.id,
      };
    });
    const receipt = await this.inv.recordReceipt(
      tx,
      auth,
      {
        clientRef: body.clientRef,
        locationId: po.locationId,
        kind: 'receipt',
        supplierId: supplier.id,
        supplierName: supplier.name,
        reference: body.reference ?? null,
        note: body.note ?? null,
        payment: body.payment,
        payAccountId: body.payAccountId ?? null,
        dueOn: body.dueOn ?? null,
        purchaseOrderId: po.id,
      },
      lines,
      ip,
    );
    let complete = true;
    for (const pl of po.lines) {
      const got = body.lines.find((l) => l.poLineId === pl.id);
      const after = toMilli(num(pl.receivedQty)) + (got ? toMilli(got.qty) : 0);
      if (got) await tx.purchaseOrderLine.update({ where: { id: pl.id }, data: { receivedQty: dec3(after) } });
      if (after < toMilli(num(pl.unitQty))) complete = false;
    }
    await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'received' : 'partially_received' } });
    return { receipt, order: await this.order(tx, auth, id) };
  }

  /** Items below their reorder point at a location, with the supplier that last delivered them (for a new PO). */
  async suggestions(tx: Tx, auth: TenantAuth, locationId: string) {
    const stock = await this.inv.stock(tx, auth, locationId);
    const low = stock.items.filter((i) => i.suggestion !== null && i.suggestion > 0);
    const links = await tx.supplierItem.findMany({ where: { itemId: { in: low.map((i) => i.id) } }, orderBy: { lastPriceAt: 'desc' } });
    const names = await this.payables.supplierNames(tx, links.map((l) => l.supplierId));
    return low.map((i) => {
      const l = links.find((x) => x.itemId === i.id);
      const factor = l ? num(l.unitFactor) : 1;
      return {
        itemId: i.id,
        name: i.name,
        unit: i.unit,
        available: i.available,
        suggestion: i.suggestion,
        supplier: l ? { id: l.supplierId, name: names.get(l.supplierId) ?? '—' } : null,
        purchaseUnit: l?.unitName ?? i.unit,
        purchaseQty: Math.ceil((i.suggestion ?? 0) / factor),
        lastPrice: l?.lastPrice != null ? Number(l.lastPrice) : null,
      };
    });
  }

  // ================================================================ returns

  async returns(tx: Tx, auth: TenantAuth) {
    const locs = await this.accessibleLocations(tx, auth);
    const rows = await tx.purchaseReturn.findMany({ where: { locationId: { in: [...locs.keys()] } }, include: { lines: true }, orderBy: { number: 'desc' }, take: 100 });
    const names = await this.payables.supplierNames(tx, rows.map((r) => r.supplierId));
    const items = await this.ledger.items(tx, rows.flatMap((r) => r.lines.map((l) => l.itemId)));
    const bills = await tx.supplierBill.findMany({ where: { id: { in: rows.map((r) => r.billId).filter((x): x is string => !!x) } }, select: { id: true, number: true } });
    return rows.map((r) => ({
      id: r.id,
      number: docNo('RTR', r.number),
      supplier: { id: r.supplierId, name: names.get(r.supplierId) ?? '—' },
      location: { id: r.locationId, name: locs.get(r.locationId)?.name ?? '—' },
      settlement: r.settlement,
      bill: r.billId ? { id: r.billId, number: docNo('TGH', bills.find((b) => b.id === r.billId)?.number ?? 0) } : null,
      total: Number(r.total),
      stockValue: Number(r.stockValue),
      reason: r.reason,
      note: r.note,
      createdAt: r.createdAt,
      lines: r.lines
        .sort((a, b) => a.position - b.position)
        .map((l) => ({ itemId: l.itemId, name: items.get(l.itemId)?.name ?? '—', unitName: l.unitName, unitQty: num(l.unitQty), unitPrice: Number(l.unitPrice), value: Number(l.value) })),
    }));
  }

  /**
   * Goods sent back: they leave stock at their average cost; the supplier credits a bill or pays back.
   * The difference between the two is a purchase price variance.
   */
  async createReturn(tx: Tx, auth: TenantAuth, body: PurchaseReturnInput, ip?: string) {
    const prior = await tx.purchaseReturn.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: body.clientRef } } });
    if (prior) return { id: prior.id, replayed: true };
    await this.inv.location(tx, auth, body.locationId);
    const supplier = await tx.supplier.findUnique({ where: { id: body.supplierId } });
    if (!supplier) throw badRequest('UNKNOWN_SUPPLIER', 'Pemasok tidak ditemukan');
    const items = await this.inv.loadItems(tx, body.lines.map((l) => l.itemId));
    const lines = body.lines.map((l, position) => {
      const it = items.get(l.itemId)!;
      const q = enteredToMilli(l.qty, l.unit, it.baseUnit, it.units);
      if (q === null || q <= 0) throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${l.unit}" tidak dikenal`, { lineIndex: position });
      return { it, position, qMilli: q, unitName: l.unit || it.baseUnit, unitQty: l.qty, unitPrice: l.unitPrice, value: Math.round(l.qty * l.unitPrice) };
    });
    // only what is in stock can go back
    const bal = await tx.stockBalance.findMany({ where: { locationId: body.locationId, itemId: { in: lines.map((l) => l.it.id) } } });
    for (const l of lines) {
      const have = milli(bal.find((b) => b.itemId === l.it.id)?.qty);
      if (l.qMilli > have)
        throw conflict('RETURN_EXCEEDS_STOCK', `${l.it.name}: stok hanya ${have / 1000} ${l.it.baseUnit}`);
    }
    const total = lines.reduce((a, l) => a + l.value, 0);
    let billId: string | null = null;
    let accountId: string | null = null;
    if (body.settlement === 'credit') {
      const bill = body.billId
        ? await tx.supplierBill.findUnique({ where: { id: body.billId } })
        : await tx.supplierBill.findFirst({ where: { supplierId: supplier.id, status: { in: ['open', 'partially_paid'] } }, orderBy: { dueOn: 'asc' } });
      if (!bill || bill.supplierId !== supplier.id)
        throw badRequest('NO_OPEN_BILL', `Tidak ada tagihan terbuka dari ${supplier.name}; pilih pengembalian tunai atau transfer`);
      billId = bill.id;
      await this.payables.credit(tx, bill.id, total);
    } else {
      accountId = await this.payables.cashAccountFor(tx, body.settlement, body.accountId);
    }

    const id = randomUUID();
    let stockValue = 0;
    for (const l of [...lines].sort((a, b) => (a.it.id < b.it.id ? -1 : 1))) {
      const r = await this.ledger.move(tx, {
        tenantId: auth.tenant.id,
        locationId: body.locationId,
        item: l.it,
        kind: 'purchase_return',
        qtyMilli: -l.qMilli,
        source: { type: 'purchase_return', id, line: l.position },
        note: body.reason,
        createdBy: auth.user.id,
      });
      stockValue += -r.value;
    }
    const number = await this.journals.nextNumber(tx, auth.tenant.id, 'ret');
    await tx.purchaseReturn.create({
      data: {
        id,
        tenantId: auth.tenant.id,
        number,
        clientRef: body.clientRef,
        supplierId: supplier.id,
        locationId: body.locationId,
        receiptId: body.receiptId ?? null,
        billId,
        settlement: body.settlement,
        accountId,
        total: BigInt(total),
        stockValue: BigInt(stockValue),
        reason: body.reason,
        note: body.note ?? null,
        createdBy: auth.user.id,
        lines: {
          create: lines.map((l) => ({
            position: l.position,
            itemId: l.it.id,
            unitName: l.unitName,
            unitQty: new Prisma.Decimal(l.unitQty.toFixed(3)),
            qty: dec3(l.qMilli),
            unitPrice: BigInt(l.unitPrice),
            value: BigInt(l.value),
          })),
        },
      },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'purchasing.returned', entityType: 'purchase_return', entityId: id, data: { number, total, stockValue, settlement: body.settlement, billId }, ip });
    return { id, number: docNo('RTR', number), total, stockValue };
  }
}
