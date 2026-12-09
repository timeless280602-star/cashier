import { Prisma, PrismaClient } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

export interface DbContext {
  tenantId: string;
  userId?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs `fn` in one transaction with `app.tenant_id` set for that transaction only
 * (set_config(..., true) is transaction-local, so pooled connections never leak a tenant).
 * Used with the tos_app client, whose role is subject to Row-Level Security.
 */
export async function runInTenant<T>(
  client: PrismaClient,
  ctx: DbContext,
  fn: (tx: Tx) => Promise<T>,
  options?: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number },
): Promise<T> {
  if (!UUID_RE.test(ctx.tenantId)) throw new Error('runInTenant: invalid tenant id');
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
      return fn(tx);
    },
    // under a lunch rush requests queue for a pooled connection instead of failing after Prisma's 2 s default
    { isolationLevel: options?.isolationLevel, timeout: options?.timeout ?? 15_000, maxWait: 10_000 },
  );
}

export function createClient(url: string): PrismaClient {
  return new PrismaClient({ datasourceUrl: url });
}
