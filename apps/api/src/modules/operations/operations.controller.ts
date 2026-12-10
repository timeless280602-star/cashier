import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  areaSchema,
  areaUpdateSchema,
  deviceStationSchema,
  kdsItemBumpSchema,
  kdsTicketBumpSchema,
  orderMergeSchema,
  orderSplitSchema,
  reservationSchema,
  reservationUpdateSchema,
  sessionMergeSchema,
  sessionMoveSchema,
  sessionOpenSchema,
  stationSchema,
  stationUpdateSchema,
  tableLayoutSchema,
  tableSchema,
  tableUpdateSchema,
} from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import type { Request } from 'express';
import { z } from 'zod';
import { canAccessOutlet, clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { ApiZodBody, ZBody } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { RealtimeService } from '../../infra/realtime.service';
import { AuditService } from '../audit/audit.service';
import { requireOutlet } from './outlet';
import { BillsService } from './bills.service';
import { FloorService } from './floor.service';
import { KitchenService } from './kitchen.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const has = (a: TenantAuth, ...perms: string[]) => perms.some((p) => a.tenant.permissions.includes(p));
const RES_OVERLAP = /reservations_no_overlap/;

@ApiTags('operations')
@Controller()
export class OperationsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly rt: RealtimeService,
    private readonly kitchen: KitchenService,
    private readonly floorSvc: FloorService,
    private readonly bills: BillsService,
  ) {}

  private outletOf(auth: TenantAuth, q?: string) {
    const id = auth.device?.outletId ?? q;
    if (!isUuid(id)) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (!canAccessOutlet(auth, id)) throw forbidden('Outlet di luar akses Anda');
    return id;
  }

  // ================================================================ stations & routing
  @Get('stations')
  @TenantRequired()
  stations(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string) {
    const id = this.outletOf(auth, outletId);
    return this.db.tenant(ctx(auth), async (tx) =>
      (await requireOutlet(tx, id)) &&
      (await tx.station.findMany({ where: { outletId: id }, orderBy: [{ status: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }], include: { routes: true } })).map((s) => ({
        id: s.id,
        outletId: s.outletId,
        name: s.name,
        kind: s.kind,
        isDefault: s.isDefault,
        sortOrder: s.sortOrder,
        status: s.status,
        categoryIds: s.routes.map((r) => r.categoryId),
      })),
    );
  }

  @Post('stations')
  @RequirePermissions('floor.manage')
  @ApiZodBody(stationSchema)
  createStation(@TenantAuthParam() auth: TenantAuth, @ZBody(stationSchema) b: z.infer<typeof stationSchema>, @Req() req: Request) {
    this.outletOf(auth, b.outletId);
    return this.uniq('Nama stasiun atau kategori sudah dipakai', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        await requireOutlet(tx, b.outletId);
        if (b.isDefault) await tx.station.updateMany({ where: { outletId: b.outletId, isDefault: true }, data: { isDefault: false } });
        const s = await tx.station.create({ data: { tenantId: auth.tenant.id, outletId: b.outletId, name: b.name, kind: b.kind, isDefault: b.isDefault, sortOrder: b.sortOrder ?? 0 } });
        await this.setRoutes(tx, auth, s.id, b.outletId, b.categoryIds);
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'station.created', entityType: 'station', entityId: s.id, data: { name: b.name, categories: b.categoryIds.length }, ip: clientIp(req) });
        this.rt.emitAfter(tx, auth.tenant.id, b.outletId, ['kds']);
        return { id: s.id };
      }),
    );
  }

  @Patch('stations/:id')
  @RequirePermissions('floor.manage')
  @ApiZodBody(stationUpdateSchema)
  updateStation(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(stationUpdateSchema) b: z.infer<typeof stationUpdateSchema>, @Req() req: Request) {
    return this.uniq('Nama stasiun atau kategori sudah dipakai', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        const s = await tx.station.findUnique({ where: { id } });
        if (!s || !canAccessOutlet(auth, s.outletId)) throw notFound('Stasiun');
        if (b.isDefault) await tx.station.updateMany({ where: { outletId: s.outletId, isDefault: true, id: { not: id } }, data: { isDefault: false } });
        const { categoryIds, ...rest } = b;
        await tx.station.update({ where: { id }, data: rest });
        if (categoryIds) await this.setRoutes(tx, auth, id, s.outletId, categoryIds);
        if (b.status === 'archived') {
          // an archived station neither receives routed items nor acts as the default
          await tx.station.update({ where: { id }, data: { isDefault: false } });
          await tx.stationCategory.deleteMany({ where: { stationId: id } });
          await tx.device.updateMany({ where: { stationId: id }, data: { stationId: null } });
        }
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'station.updated', entityType: 'station', entityId: id, data: b as object, ip: clientIp(req) });
        this.rt.emitAfter(tx, auth.tenant.id, s.outletId, ['kds']);
        return { id };
      }),
    );
  }

  private async setRoutes(tx: Tx, auth: TenantAuth, stationId: string, outletId: string, categoryIds: string[]) {
    const ids = [...new Set(categoryIds)];
    if (ids.length && (await tx.category.count({ where: { id: { in: ids } } })) !== ids.length) throw badRequest('INVALID_CATEGORY', 'Kategori tidak dikenal');
    await tx.stationCategory.deleteMany({ where: { stationId } });
    // a category moves here from whichever station of this outlet had it
    if (ids.length) await tx.stationCategory.deleteMany({ where: { outletId, categoryId: { in: ids } } });
    if (ids.length) await tx.stationCategory.createMany({ data: ids.map((categoryId) => ({ tenantId: auth.tenant.id, outletId, stationId, categoryId })) });
  }

  @Patch('devices/:id/station')
  @RequirePermissions('device.manage')
  @ApiZodBody(deviceStationSchema)
  deviceStation(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(deviceStationSchema) b: z.infer<typeof deviceStationSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const d = await tx.device.findUnique({ where: { id } });
      if (!d || !canAccessOutlet(auth, d.outletId)) throw notFound('Perangkat');
      if (d.type !== 'kds') throw badRequest('NOT_KDS', 'Stasiun hanya untuk perangkat KDS');
      if (b.stationId) {
        const s = await tx.station.findUnique({ where: { id: b.stationId } });
        if (!s || s.outletId !== d.outletId || s.status !== 'active') throw badRequest('INVALID_STATION', 'Stasiun tidak ada di outlet perangkat');
      }
      await tx.device.update({ where: { id }, data: { stationId: b.stationId } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'device.station_set', entityType: 'device', entityId: id, data: { stationId: b.stationId }, ip: clientIp(req) });
      return { id, stationId: b.stationId };
    });
  }

  // ================================================================ KDS
  private assertKds(auth: TenantAuth) {
    if (!has(auth, 'kds.access', 'pos.access')) throw forbidden();
  }

  @Get('kds')
  @TenantRequired()
  kds(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string, @Query('stationId') stationId?: string) {
    this.assertKds(auth);
    const id = this.outletOf(auth, outletId);
    const st = auth.device?.type === 'kds' && auth.device.stationId ? auth.device.stationId : isUuid(stationId) ? stationId : undefined;
    return this.kitchen.tickets(auth, id, st);
  }

  @Post('kds/items/:id')
  @HttpCode(200)
  @TenantRequired()
  @ApiZodBody(kdsItemBumpSchema)
  bumpItem(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(kdsItemBumpSchema) b: z.infer<typeof kdsItemBumpSchema>) {
    this.assertKds(auth);
    return this.kitchen.bumpItem(auth, id, b.status);
  }

  @Post('kds/orders/:id')
  @HttpCode(200)
  @TenantRequired()
  @ApiZodBody(kdsTicketBumpSchema)
  bumpTicket(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(kdsTicketBumpSchema) b: z.infer<typeof kdsTicketBumpSchema>) {
    this.assertKds(auth);
    return this.kitchen.bumpTicket(auth, id, b.status, b.stationId);
  }

  // ================================================================ floor plan (layout)
  @Get('floor')
  @RequirePermissions('pos.access')
  floor(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string) {
    return this.floorSvc.floor(auth, this.outletOf(auth, outletId));
  }

  @Get('floor/layout')
  @RequirePermissions('floor.manage')
  layout(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string) {
    return this.floorSvc.floor(auth, this.outletOf(auth, outletId));
  }

  @Post('floor/areas')
  @RequirePermissions('floor.manage')
  @ApiZodBody(areaSchema)
  createArea(@TenantAuthParam() auth: TenantAuth, @ZBody(areaSchema) b: z.infer<typeof areaSchema>) {
    this.outletOf(auth, b.outletId);
    return this.uniq('Nama area sudah dipakai', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        await requireOutlet(tx, b.outletId);
        const a = await tx.diningArea.create({ data: { tenantId: auth.tenant.id, outletId: b.outletId, name: b.name, sortOrder: b.sortOrder ?? 0 } });
        this.rt.emitAfter(tx, auth.tenant.id, b.outletId, ['floor']);
        return { id: a.id };
      }),
    );
  }

  @Patch('floor/areas/:id')
  @RequirePermissions('floor.manage')
  @ApiZodBody(areaUpdateSchema)
  updateArea(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(areaUpdateSchema) b: z.infer<typeof areaUpdateSchema>) {
    return this.uniq('Nama area sudah dipakai', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        const a = await tx.diningArea.findUnique({ where: { id } });
        if (!a || !canAccessOutlet(auth, a.outletId)) throw notFound('Area');
        await tx.diningArea.update({ where: { id }, data: b });
        this.rt.emitAfter(tx, auth.tenant.id, a.outletId, ['floor']);
        return { id };
      }),
    );
  }

  @Delete('floor/areas/:id')
  @RequirePermissions('floor.manage')
  deleteArea(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const a = await tx.diningArea.findUnique({ where: { id }, include: { tables: { where: { status: 'active' }, select: { id: true } } } });
      if (!a || !canAccessOutlet(auth, a.outletId)) throw notFound('Area');
      if (a.tables.length) throw conflict('AREA_HAS_TABLES', 'Pindahkan atau arsipkan meja di area ini dulu');
      if (await tx.diningTable.count({ where: { areaId: id } })) throw conflict('AREA_HAS_TABLES', 'Area ini masih punya riwayat meja');
      await tx.diningArea.delete({ where: { id } });
      this.rt.emitAfter(tx, auth.tenant.id, a.outletId, ['floor']);
      return { ok: true };
    });
  }

  @Post('floor/tables')
  @RequirePermissions('floor.manage')
  @ApiZodBody(tableSchema)
  createTable(@TenantAuthParam() auth: TenantAuth, @ZBody(tableSchema) b: z.infer<typeof tableSchema>) {
    return this.uniq('Nomor meja sudah dipakai di outlet ini', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        const a = await tx.diningArea.findUnique({ where: { id: b.areaId } });
        if (!a || !canAccessOutlet(auth, a.outletId)) throw notFound('Area');
        const t = await tx.diningTable.create({ data: { tenantId: auth.tenant.id, outletId: a.outletId, ...b } });
        this.rt.emitAfter(tx, auth.tenant.id, a.outletId, ['floor']);
        return { id: t.id };
      }),
    );
  }

  @Patch('floor/tables/:id')
  @RequirePermissions('floor.manage')
  @ApiZodBody(tableUpdateSchema)
  updateTable(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(tableUpdateSchema) b: z.infer<typeof tableUpdateSchema>) {
    return this.uniq('Nomor meja sudah dipakai di outlet ini', () =>
      this.db.tenant(ctx(auth), async (tx) => {
        const t = await tx.diningTable.findUnique({ where: { id } });
        if (!t || !canAccessOutlet(auth, t.outletId)) throw notFound('Meja');
        if (b.areaId) {
          const a = await tx.diningArea.findUnique({ where: { id: b.areaId } });
          if (!a || a.outletId !== t.outletId) throw badRequest('INVALID_AREA', 'Area di outlet lain');
        }
        if (b.status === 'archived' && (await tx.tableSession.findFirst({ where: { tableId: id, closedAt: null } }))) throw conflict('TABLE_IN_USE', 'Meja sedang dipakai');
        await tx.diningTable.update({ where: { id }, data: b });
        this.rt.emitAfter(tx, auth.tenant.id, t.outletId, ['floor']);
        return { id };
      }),
    );
  }

  /** Save the floor plan after dragging tables around (one transaction). */
  @Put('floor/layout')
  @RequirePermissions('floor.manage')
  @ApiZodBody(tableLayoutSchema)
  saveLayout(@TenantAuthParam() auth: TenantAuth, @ZBody(tableLayoutSchema) b: z.infer<typeof tableLayoutSchema>) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.diningTable.findMany({ where: { id: { in: b.tables.map((t) => t.id) } }, select: { id: true, outletId: true } });
      if (rows.length !== b.tables.length || rows.some((r) => !canAccessOutlet(auth, r.outletId))) throw notFound('Meja');
      for (const t of b.tables) await tx.diningTable.update({ where: { id: t.id }, data: { x: t.x, y: t.y, w: t.w, h: t.h } });
      for (const o of new Set(rows.map((r) => r.outletId))) this.rt.emitAfter(tx, auth.tenant.id, o, ['floor']);
      return { saved: b.tables.length };
    });
  }

  // ================================================================ table sessions
  @Post('table-sessions')
  @RequirePermissions('pos.access')
  @ApiZodBody(sessionOpenSchema)
  open(@TenantAuthParam() auth: TenantAuth, @ZBody(sessionOpenSchema) b: z.infer<typeof sessionOpenSchema>) {
    return this.floorSvc.open(auth, b);
  }

  @Get('table-sessions/:id')
  @RequirePermissions('pos.access')
  session(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.floorSvc.get(auth, id);
  }

  @Post('table-sessions/:id/move')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  @ApiZodBody(sessionMoveSchema)
  move(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(sessionMoveSchema) b: z.infer<typeof sessionMoveSchema>) {
    return this.floorSvc.move(auth, id, b.toTableId);
  }

  @Post('table-sessions/:id/merge')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  @ApiZodBody(sessionMergeSchema)
  mergeTables(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(sessionMergeSchema) b: z.infer<typeof sessionMergeSchema>) {
    return this.floorSvc.merge(auth, id, b.intoSessionId);
  }

  @Post('table-sessions/:id/close')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  close(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.floorSvc.close(auth, id);
  }

  // ================================================================ split & merge bills
  @Post('orders/:id/split')
  @RequirePermissions('pos.access')
  @ApiZodBody(orderSplitSchema)
  split(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(orderSplitSchema) b: z.infer<typeof orderSplitSchema>) {
    return this.bills.split(auth, id, b.items);
  }

  @Post('orders/:id/merge')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  @ApiZodBody(orderMergeSchema)
  mergeBills(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(orderMergeSchema) b: z.infer<typeof orderMergeSchema>) {
    return this.bills.merge(auth, id, b.orderIds);
  }

  // ================================================================ reservations
  @Get('reservations')
  @RequirePermissions('reservations.manage')
  reservations(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string, @Query('date') date?: string) {
    const id = this.outletOf(auth, outletId);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('DATE_REQUIRED', 'Pilih tanggal');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outlet = await requireOutlet(tx, id);
      const { from, to } = dayRange(date, outlet.timezone);
      const rows = await tx.reservation.findMany({ where: { outletId: id, startsAt: { gte: from, lt: to } }, orderBy: { startsAt: 'asc' } });
      const tables = new Map((await tx.diningTable.findMany({ where: { outletId: id }, select: { id: true, label: true } })).map((t) => [t.id, t.label]));
      return rows.map((r) => ({ ...this.resOut(r), tableLabel: r.tableId ? (tables.get(r.tableId) ?? null) : null }));
    });
  }

  @Post('reservations')
  @RequirePermissions('reservations.manage')
  @ApiZodBody(reservationSchema)
  createReservation(@TenantAuthParam() auth: TenantAuth, @ZBody(reservationSchema) b: z.infer<typeof reservationSchema>, @Req() req: Request) {
    this.outletOf(auth, b.outletId);
    return this.overlap(() =>
      this.db.tenant(ctx(auth), async (tx) => {
        await requireOutlet(tx, b.outletId);
        if (b.tableId) await this.tableAt(tx, b.tableId, b.outletId, b.partySize);
        const startsAt = new Date(b.startsAt);
        const r = await tx.reservation.create({
          data: {
            tenantId: auth.tenant.id,
            outletId: b.outletId,
            tableId: b.tableId ?? null,
            customerName: b.customerName,
            phone: b.phone ?? null,
            partySize: b.partySize,
            startsAt,
            endsAt: new Date(startsAt.getTime() + b.durationMin * 60_000),
            note: b.note ?? null,
            createdBy: auth.user.id,
          },
        });
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'reservation.created', entityType: 'reservation', entityId: r.id, data: { name: b.customerName, partySize: b.partySize, startsAt: b.startsAt, tableId: b.tableId ?? null }, ip: clientIp(req) });
        this.rt.emitAfter(tx, auth.tenant.id, b.outletId, ['reservations', 'floor']);
        return this.resOut(r);
      }),
    );
  }

  @Patch('reservations/:id')
  @RequirePermissions('reservations.manage')
  @ApiZodBody(reservationUpdateSchema)
  updateReservation(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(reservationUpdateSchema) b: z.infer<typeof reservationUpdateSchema>, @Req() req: Request) {
    return this.overlap(() =>
      this.db.tenant(ctx(auth), async (tx) => {
        const r = await tx.reservation.findUnique({ where: { id } });
        if (!r || !canAccessOutlet(auth, r.outletId)) throw notFound('Reservasi');
        if (r.status === 'seated' && b.status && b.status !== 'completed') throw conflict('RESERVATION_SEATED', 'Tamu sudah duduk; tutup mejanya dari POS');
        if (b.tableId) await this.tableAt(tx, b.tableId, r.outletId, b.partySize ?? r.partySize);
        const startsAt = b.startsAt ? new Date(b.startsAt) : r.startsAt;
        const duration = b.durationMin ?? Math.round((r.endsAt.getTime() - r.startsAt.getTime()) / 60_000);
        const { durationMin: _d, startsAt: _s, ...rest } = b;
        const u = await tx.reservation.update({ where: { id }, data: { ...rest, startsAt, endsAt: new Date(startsAt.getTime() + duration * 60_000) } });
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'reservation.updated', entityType: 'reservation', entityId: id, data: b as object, ip: clientIp(req) });
        this.rt.emitAfter(tx, auth.tenant.id, r.outletId, ['reservations', 'floor']);
        return this.resOut(u);
      }),
    );
  }

  private async tableAt(tx: Tx, tableId: string, outletId: string, partySize: number) {
    const t = await tx.diningTable.findUnique({ where: { id: tableId } });
    if (!t || t.outletId !== outletId || t.status !== 'active') throw badRequest('INVALID_TABLE', 'Meja tidak ada di outlet ini');
    if (partySize > t.seats * 2) throw badRequest('TABLE_TOO_SMALL', `Meja ${t.label} hanya ${t.seats} kursi`);
    return t;
  }

  private resOut(r: { id: string; outletId: string; tableId: string | null; customerName: string; phone: string | null; partySize: number; startsAt: Date; endsAt: Date; status: string; note: string | null; sessionId: string | null }) {
    return {
      id: r.id,
      outletId: r.outletId,
      tableId: r.tableId,
      customerName: r.customerName,
      phone: r.phone,
      partySize: r.partySize,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      durationMin: Math.round((r.endsAt.getTime() - r.startsAt.getTime()) / 60_000),
      status: r.status,
      note: r.note,
      sessionId: r.sessionId,
    };
  }

  private async overlap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e: any) {
      const msg = String(e?.message ?? '') + String(e?.meta?.message ?? '') + JSON.stringify(e?.meta ?? {});
      if (RES_OVERLAP.test(msg) || e?.code === 'P2004' || /exclusion constraint|23P01/.test(msg)) throw conflict('TABLE_BOOKED', 'Meja sudah dipesan pada jam tersebut');
      throw e;
    }
  }

  private async uniq<T>(message: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e: any) {
      if (e?.code === 'P2002') throw conflict('DUPLICATE', message);
      throw e;
    }
  }
}

/** [start, end) of a calendar day in the outlet's timezone, as UTC instants. */
export function dayRange(date: string, tz: string) {
  const guess = new Date(`${date}T00:00:00Z`);
  const offsetMin = (d: Date) => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
    const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
    return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - d.getTime()) / 60_000;
  };
  const from = new Date(guess.getTime() - offsetMin(guess) * 60_000);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}
