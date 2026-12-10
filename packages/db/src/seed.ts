/**
 * Seeds plans, the platform super admin, and two demo tenants (coffee shop, restaurant).
 * Idempotent: safe to run repeatedly. Uses the tos_system connection.
 *
 * Required env: DATABASE_SYSTEM_URL, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD.
 * Optional: SEED_DEMO=1 to create demo tenants (password = SEED_DEMO_PASSWORD).
 */
import { hash } from '@node-rs/argon2';
import { createClient } from './tenant-db';
import { provisionTenant } from './provision';

const PLANS = [
  { code: 'starter', name: 'Starter', maxOutlets: 1, maxMembers: 10, maxDevices: 3 },
  { code: 'growth', name: 'Growth', maxOutlets: 5, maxMembers: 50, maxDevices: 20 },
  { code: 'enterprise', name: 'Enterprise', maxOutlets: 100, maxMembers: 2000, maxDevices: 500 },
];

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

export const ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

async function main() {
  const db = createClient(required('DATABASE_SYSTEM_URL'));
  try {
    for (const p of PLANS) await db.plan.upsert({ where: { code: p.code }, update: p, create: p });

    const adminEmail = required('SEED_ADMIN_EMAIL').toLowerCase();
    const adminPassword = required('SEED_ADMIN_PASSWORD');
    await db.user.upsert({
      where: { email: adminEmail },
      update: { isPlatformAdmin: true },
      create: {
        email: adminEmail,
        name: 'Platform Admin',
        passwordHash: await hash(adminPassword, ARGON2_OPTIONS),
        isPlatformAdmin: true,
      },
    });
    console.log(`platform admin: ${adminEmail}`);

    if (process.env.SEED_DEMO === '1') {
      const demoPassword = required('SEED_DEMO_PASSWORD');
      const demos = [
        { email: 'owner@kopisenja.test', name: 'Bima (Owner)', business: 'Kopi Senja', outlets: ['Kemang', 'Senopati'], plan: 'growth' },
        { email: 'owner@rumahmakanlaras.test', name: 'Laras (Owner)', business: 'Rumah Makan Laras', outlets: ['Bintaro'], plan: 'starter' },
      ];
      for (const d of demos) {
        if (await db.user.findUnique({ where: { email: d.email } })) {
          console.log(`demo exists: ${d.business}`);
          continue;
        }
        await db.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: { email: d.email, name: d.name, passwordHash: await hash(demoPassword, ARGON2_OPTIONS) },
          });
          const { tenant } = await provisionTenant(tx, {
            userId: user.id,
            businessName: d.business,
            planCode: d.plan,
            outletName: d.outlets[0],
          });
          for (const [i, o] of d.outlets.slice(1).entries())
            await tx.outlet.create({ data: { tenantId: tenant.id, name: o, code: `OUT${i + 2}` } });
        });
        console.log(`demo tenant: ${d.business} (${d.email})`);
      }
    }
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
