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

  tenant<T>(ctx: { tenantId: string; userId?: string | null }, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return runInTenant(this.app, ctx, fn);
  }

  async onModuleDestroy() {
    await Promise.all([this.app.$disconnect(), this.system.$disconnect()]);
  }
}
