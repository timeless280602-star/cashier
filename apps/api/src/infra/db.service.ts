import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createClient, runInTenant, type PrismaClient, type Tx } from '@tenant-os/db';
import { CONFIG, type AppConfig } from '../config';

/**
 * Two connections with different database roles:
 *  - `tenant(ctx, fn)`: tos_app, RLS enforced. All tenant data access goes through here.
 *  - `system`: tos_system (BYPASSRLS). Only for auth lookups and the platform module.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  readonly app: PrismaClient;
  readonly system: PrismaClient;

  constructor(@Inject(CONFIG) cfg: AppConfig) {
    this.app = createClient(cfg.DATABASE_URL);
    this.system = createClient(cfg.DATABASE_SYSTEM_URL);
  }

  private readonly commitHooks = new WeakMap<object, Array<() => void>>();

  async tenant<T>(ctx: { tenantId: string; userId?: string | null }, fn: (tx: Tx) => Promise<T>): Promise<T> {
    let current: object | undefined;
    const result = await runInTenant(this.app, ctx, (tx) => {
      current = tx;
      return fn(tx);
    });
    const hooks = current ? this.commitHooks.get(current) : undefined;
    if (current && hooks) {
      this.commitHooks.delete(current);
      for (const h of hooks) {
        try {
          h();
        } catch {
          /* a notification must never fail the request */
        }
      }
    }
    return result;
  }

  /** Runs `fn` only if and after the tenant transaction `tx` commits (e.g. realtime notifications). */
  afterCommit(tx: Tx, fn: () => void) {
    const list = this.commitHooks.get(tx) ?? [];
    list.push(fn);
    this.commitHooks.set(tx, list);
  }

  async onModuleDestroy() {
    await Promise.all([this.app.$disconnect(), this.system.$disconnect()]);
  }
}
