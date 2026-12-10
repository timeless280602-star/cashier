import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { Tx } from '@tenant-os/db';
import { coversPermissions } from '@tenant-os/contracts';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { RateLimiter } from '../../infra/redis.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';
import { outletScope, type AuthContext, type TenantAuth } from '../../common/auth-context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { hashSecret, newToken, sha256 } from '../../common/crypto';

const INVITE_TTL_DAYS = 7;
const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

export interface ListParams {
  page: number;
  pageSize: number;
  q?: string;
  status?: string;
}

@Injectable()
export class MembersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  // ------------------------------------------------------------ members

  list(auth: TenantAuth, p: ListParams) {
    const scope = outletScope(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const where = {
        ...(p.status === 'suspended' ? { status: 'suspended' as const } : p.status === 'all' ? {} : { status: 'active' as const }),
        ...(scope ? { OR: [{ allOutlets: true }, { outlets: { some: { outletId: { in: scope } } } }] } : {}),
        ...(p.q
          ? { user: { OR: [{ name: { contains: p.q, mode: 'insensitive' as const } }, { email: { contains: p.q.toLowerCase() } }] } }
          : {}),
      };
      const [total, rows] = await Promise.all([
        tx.membership.count({ where }),
        tx.membership.findMany({
          where,
          orderBy: { createdAt: 'asc' },
          skip: (p.page - 1) * p.pageSize,
          take: p.pageSize,
          include: {
            user: { select: { id: true, name: true, email: true, mfaEnabled: true } },
            role: { select: { id: true, key: true, name: true } },
            outlets: { select: { outlet: { select: { id: true, name: true, code: true } } } },
          },
        }),
      ]);
      return {
        total,
        page: p.page,
        pageSize: p.pageSize,
        items: rows.map((m) => ({
          id: m.id,
          status: m.status,
          allOutlets: m.allOutlets,
          hasPin: !!m.pinHash,
          createdAt: m.createdAt,
          user: m.user,
          role: m.role,
          outlets: m.outlets.map((o) => o.outlet),
          isSelf: m.userId === auth.user.id,
        })),
      };
    });
  }

  update(auth: TenantAuth, id: string, body: { roleId?: string; status?: 'active' | 'suspended'; allOutlets?: boolean; outletIds?: string[] }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const m = await tx.membership.findUnique({ where: { id }, include: { role: true, outlets: true } });
      if (!m) throw notFound('Staf');
      if (m.id === auth.tenant.membershipId && (body.roleId || body.status || body.allOutlets !== undefined || body.outletIds))
        throw forbidden('Anda tidak bisa mengubah role, status, atau outlet akun Anda sendiri');
      await this.assertCanManage(tx, auth, m.role);

      let newRole = m.role;
      if (body.roleId && body.roleId !== m.roleId) {
        const r = await tx.role.findUnique({ where: { id: body.roleId } });
        if (!r) throw badRequest('INVALID_ROLE', 'Role tidak ditemukan');
        await this.assertCanGrant(auth, r);
        newRole = r;
      }
      // Losing the last active owner would lock the business out.
      if (m.role.key === 'owner' && m.status === 'active' && (newRole.key !== 'owner' || body.status === 'suspended')) {
        const owners = await tx.membership.count({ where: { status: 'active', role: { key: 'owner' } } });
        if (owners <= 1) throw conflict('LAST_OWNER', 'Bisnis harus memiliki minimal satu owner aktif');
      }
      if (body.outletIds) await this.assertOutlets(tx, auth, body.outletIds);

      const updated = await tx.membership.update({
        where: { id },
        data: {
          roleId: newRole.id,
          ...(body.status ? { status: body.status } : {}),
          ...(body.allOutlets !== undefined ? { allOutlets: body.allOutlets } : {}),
        },
      });
      if (body.outletIds) {
        await tx.membershipOutlet.deleteMany({ where: { membershipId: id } });
        if (body.outletIds.length)
          await tx.membershipOutlet.createMany({ data: body.outletIds.map((outletId) => ({ tenantId: auth.tenant.id, membershipId: id, outletId })) });
      }
      if (!updated.allOutlets && body.outletIds?.length === 0)
        throw badRequest('VALIDATION', 'Pilih minimal satu outlet atau semua outlet');
      if (body.status === 'suspended') await this.revokeUserSessions(m.userId, auth.tenant.id);
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'member.updated',
        entityType: 'membership',
        entityId: id,
        data: {
          ...(newRole.id !== m.roleId ? { role: { from: m.role.key, to: newRole.key } } : {}),
          ...(body.status && body.status !== m.status ? { status: { from: m.status, to: body.status } } : {}),
          ...(body.allOutlets !== undefined ? { allOutlets: body.allOutlets } : {}),
          ...(body.outletIds ? { outletIds: body.outletIds } : {}),
        },
        ip,
      });
      return { id: updated.id, status: updated.status, roleId: updated.roleId, allOutlets: updated.allOutlets };
    });
  }

  setPin(auth: TenantAuth, id: string, pin: string, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const m = await tx.membership.findUnique({ where: { id }, include: { role: true } });
      if (!m) throw notFound('Staf');
      if (m.id !== auth.tenant.membershipId) await this.assertCanManage(tx, auth, m.role);
      await tx.membership.update({ where: { id }, data: { pinHash: await hashSecret(pin) } });
      await this.limiter.reset(`pin:${id}`);
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'member.pin_set', entityType: 'membership', entityId: id, ip });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ roles

  roles(auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.role.findMany({ orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }], include: { _count: { select: { memberships: true } } } });
      return rows.map(({ _count, ...r }) => ({ ...r, memberCount: _count.memberships }));
    });
  }

  createRole(auth: TenantAuth, body: { name: string; permissions: string[] }, ip?: string) {
    if (!coversPermissions(auth.tenant.permissions, body.permissions))
      throw forbidden('Anda tidak bisa memberikan permission yang tidak Anda miliki');
    return this.db.tenant(ctx(auth), async (tx) => {
      const key = `custom_${newToken(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      const r = await tx.role.create({ data: { tenantId: auth.tenant.id, key, name: body.name, permissions: body.permissions } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'role.created', entityType: 'role', entityId: r.id, data: body, ip });
      return r;
    });
  }

  updateRole(auth: TenantAuth, id: string, body: { name?: string; permissions?: string[] }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const r = await tx.role.findUnique({ where: { id } });
      if (!r) throw notFound('Role');
      if (r.key === 'owner') throw forbidden('Role owner tidak bisa diubah');
      if (r.id === auth.tenant.roleId) throw forbidden('Anda tidak bisa mengubah role Anda sendiri');
      // Both the old and new permission sets must be within the caller's own permissions.
      if (!coversPermissions(auth.tenant.permissions, r.permissions) || (body.permissions && !coversPermissions(auth.tenant.permissions, body.permissions)))
        throw forbidden('Anda tidak bisa mengubah role dengan permission yang tidak Anda miliki');
      const updated = await tx.role.update({ where: { id }, data: body });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'role.updated',
        entityType: 'role',
        entityId: id,
        data: { name: body.name, permissions: body.permissions ? { from: r.permissions, to: body.permissions } : undefined },
        ip,
      });
      return updated;
    });
  }

  deleteRole(auth: TenantAuth, id: string, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const r = await tx.role.findUnique({ where: { id }, include: { _count: { select: { memberships: true } } } });
      if (!r) throw notFound('Role');
      if (r.isSystem) throw forbidden('Role bawaan tidak bisa dihapus');
      if (r._count.memberships > 0) throw conflict('ROLE_IN_USE', 'Role masih dipakai staf');
      const pending = await tx.invitation.count({ where: { roleId: id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } });
      if (pending > 0) throw conflict('ROLE_IN_USE', 'Batalkan undangan tertunda yang memakai role ini terlebih dahulu');
      await tx.invitation.deleteMany({ where: { roleId: id } }); // only used/revoked/expired ones remain
      await tx.role.delete({ where: { id } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'role.deleted', entityType: 'role', entityId: id, data: { name: r.name }, ip });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ invitations

  invitations(auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.invitation.findMany({
        where: { acceptedAt: null, revokedAt: null },
        orderBy: { createdAt: 'desc' },
        include: { role: { select: { id: true, name: true } } },
      });
      return rows.map(({ tokenHash: _t, ...r }) => ({ ...r, expired: r.expiresAt < new Date() }));
    });
  }

  createInvitation(auth: TenantAuth, body: { email: string; roleId: string; allOutlets: boolean; outletIds: string[] }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const role = await tx.role.findUnique({ where: { id: body.roleId } });
      if (!role) throw badRequest('INVALID_ROLE', 'Role tidak ditemukan');
      await this.assertCanGrant(auth, role);
      if (body.allOutlets && outletScope(auth) !== null) throw forbidden('Anda hanya bisa mengundang untuk outlet Anda');
      if (!body.allOutlets) await this.assertOutlets(tx, auth, body.outletIds);

      const t = await tx.tenant.findUniqueOrThrow({ where: { id: auth.tenant.id }, include: { plan: true } });
      const [members, pending] = await Promise.all([
        tx.membership.count({ where: { status: 'active' } }),
        tx.invitation.count({ where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
      ]);
      if (members + pending >= t.plan.maxMembers)
        throw conflict('PLAN_LIMIT', `Paket ${t.plan.name} hanya mengizinkan ${t.plan.maxMembers} staf`);

      const existingUser = await this.db.system.user.findUnique({ where: { email: body.email }, select: { id: true } });
      if (existingUser && (await tx.membership.findFirst({ where: { userId: existingUser.id }, select: { id: true } })))
        throw conflict('ALREADY_MEMBER', 'Orang ini sudah menjadi staf bisnis Anda');
      await tx.invitation.updateMany({ where: { email: body.email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });

      const token = newToken();
      const inv = await tx.invitation.create({
        data: {
          tenantId: auth.tenant.id,
          email: body.email,
          roleId: role.id,
          allOutlets: body.allOutlets,
          outletIds: body.allOutlets ? [] : body.outletIds,
          tokenHash: sha256(token),
          invitedBy: auth.user.id,
          expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
        },
      });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'invitation.created', entityType: 'invitation', entityId: inv.id, data: { email: body.email, role: role.key }, ip });
      // No e-mail provider is configured yet: the link is returned once for the inviter to share.
      return { id: inv.id, email: inv.email, expiresAt: inv.expiresAt, link: `${this.cfg.WEB_ORIGIN}/invite/${token}` };
    });
  }

  revokeInvitation(auth: TenantAuth, id: string, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const r = await tx.invitation.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!r.count) throw notFound('Undangan');
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'invitation.revoked', entityType: 'invitation', entityId: id, ip });
      return { ok: true };
    });
  }

  async previewInvitation(token: string) {
    const inv = await this.findInvitation(token);
    const account = await this.db.system.user.findUnique({ where: { email: inv.email }, select: { id: true } });
    return { email: inv.email, tenantName: inv.tenant.name, roleName: inv.role.name, expiresAt: inv.expiresAt, accountExists: !!account };
  }

  async acceptInvitation(token: string, body: { name?: string; password?: string }, auth: AuthContext | undefined, res: Response, meta: { ip?: string; userAgent?: string }) {
    await this.limiter.assertAllowed(`invite:ip:${meta.ip}`, 30);
    await this.limiter.hit(`invite:ip:${meta.ip}`, 3600);
    const inv = await this.findInvitation(token);
    const existing = await this.db.system.user.findUnique({ where: { email: inv.email } });
    if (existing && (!auth || auth.user.id !== existing.id || auth.mfaPending))
      throw new AppError(HttpStatus.UNAUTHORIZED, 'LOGIN_REQUIRED', `Masuk sebagai ${inv.email} untuk menerima undangan ini`);
    if (!existing && (!body.name || !body.password)) throw badRequest('VALIDATION', 'Nama dan password wajib diisi', { fields: { name: 'Wajib', password: 'Wajib' } });
    const passwordHash = existing ? null : await hashSecret(body.password!);

    return this.db.system.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date() } });
      if (!claimed.count) throw conflict('INVITATION_USED', 'Undangan sudah dipakai');
      const user = existing ?? (await tx.user.create({ data: { email: inv.email, name: body.name!, passwordHash: passwordHash! } }));
      if (await tx.membership.findUnique({ where: { tenantId_userId: { tenantId: inv.tenantId, userId: user.id } } }))
        throw conflict('ALREADY_MEMBER', 'Anda sudah menjadi anggota bisnis ini');
      const outlets = inv.allOutlets ? [] : await tx.outlet.findMany({ where: { tenantId: inv.tenantId, id: { in: inv.outletIds }, status: 'active' }, select: { id: true } });
      const m = await tx.membership.create({ data: { tenantId: inv.tenantId, userId: user.id, roleId: inv.roleId, allOutlets: inv.allOutlets } });
      if (outlets.length)
        await tx.membershipOutlet.createMany({ data: outlets.map((o) => ({ tenantId: inv.tenantId, membershipId: m.id, outletId: o.id })) });
      await this.audit.log(tx, { tenantId: inv.tenantId, actorUserId: user.id, action: 'invitation.accepted', entityType: 'membership', entityId: m.id, data: { email: inv.email }, ip: meta.ip });
      if (auth) await tx.session.update({ where: { id: auth.sessionId }, data: { tenantId: inv.tenantId } });
      else await this.sessions.create(tx, res, { userId: user.id, tenantId: inv.tenantId, ...meta });
      return { tenantId: inv.tenantId, membershipId: m.id };
    });
  }

  // ------------------------------------------------------------ helpers

  private async findInvitation(token: string) {
    const inv = await this.db.system.invitation.findUnique({
      where: { tokenHash: sha256(token) },
      include: { tenant: { select: { name: true, status: true } }, role: { select: { name: true } } },
    });
    if (!inv || inv.revokedAt || inv.acceptedAt || inv.tenant.status !== 'active') throw notFound('Undangan');
    if (inv.expiresAt < new Date()) throw new AppError(HttpStatus.GONE, 'INVITATION_EXPIRED', 'Undangan sudah kedaluwarsa. Minta undangan baru.');
    return inv;
  }

  /** Caller must hold every permission of the target's current role (no editing your superiors). */
  private async assertCanManage(_tx: Tx, auth: TenantAuth, targetRole: { key: string; permissions: string[] }) {
    if (targetRole.key === 'owner' && auth.tenant.roleKey !== 'owner') throw forbidden('Hanya owner yang bisa mengubah owner');
    if (!coversPermissions(auth.tenant.permissions, targetRole.permissions)) throw forbidden('Anda tidak bisa mengubah staf dengan akses lebih tinggi');
  }

  private async assertCanGrant(auth: TenantAuth, role: { key: string; permissions: string[] }) {
    if (role.key === 'owner' && auth.tenant.roleKey !== 'owner') throw forbidden('Hanya owner yang bisa memberikan role owner');
    if (!coversPermissions(auth.tenant.permissions, role.permissions)) throw forbidden('Anda tidak bisa memberikan role dengan akses lebih tinggi dari Anda');
  }

  private async assertOutlets(tx: Tx, auth: TenantAuth, outletIds: string[]) {
    const scope = outletScope(auth);
    if (scope && outletIds.some((id) => !scope.includes(id))) throw forbidden('Outlet di luar akses Anda');
    const found = await tx.outlet.count({ where: { id: { in: outletIds }, status: 'active' } });
    if (found !== new Set(outletIds).size) throw badRequest('INVALID_OUTLET', 'Outlet tidak ditemukan');
  }

  private async revokeUserSessions(userId: string, tenantId: string) {
    await this.db.system.session.updateMany({ where: { userId, tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
