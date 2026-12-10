import { ROLE_TEMPLATES } from '@tenant-os/contracts';
import type { Tx } from './tenant-db';

export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'bisnis';
}

export function outletCodeFrom(name: string): string {
  const words = name
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  const code = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] ?? '').slice(0, 3);
  return code.padEnd(2, 'X');
}

export interface ProvisionInput {
  userId: string;
  businessName: string;
  planCode: string;
  outletName?: string;
}

/**
 * Creates a tenant with its system roles, the owner membership and (optionally) a first outlet.
 * Must run inside a transaction on a client allowed to create tenants (tos_system).
 */
export async function provisionTenant(tx: Tx, input: ProvisionInput) {
  const plan = await tx.plan.findUniqueOrThrow({ where: { code: input.planCode } });
  const base = slugify(input.businessName);
  let slug = base;
  for (let i = 2; await tx.tenant.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${base}-${i}`;

  const tenant = await tx.tenant.create({ data: { name: input.businessName.trim(), slug, planId: plan.id } });
  await tx.role.createMany({
    data: ROLE_TEMPLATES.map((r) => ({
      tenantId: tenant.id,
      key: r.key,
      name: r.name,
      isSystem: true,
      permissions: r.permissions,
    })),
  });
  const ownerRole = await tx.role.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.id, key: 'owner' } } });
  const membership = await tx.membership.create({
    data: { tenantId: tenant.id, userId: input.userId, roleId: ownerRole.id, allOutlets: true },
  });
  const outlet = input.outletName
    ? await tx.outlet.create({
        data: { tenantId: tenant.id, name: input.outletName.trim(), code: outletCodeFrom(input.outletName) },
      })
    : null;
  return { tenant, membership, outlet };
}
