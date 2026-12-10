import { Controller, Delete, Get, Inject, Injectable, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { gatewayConfigSchema, type GatewayConfigInput } from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import type { Request } from 'express';
import { clientIp, RequirePermissions, TenantAuthParam, type TenantAuth } from '../../common/auth-context';
import { decrypt, encrypt } from '../../common/crypto';
import { badRequest, notFound } from '../../common/errors';
import { ApiZodBody, ZBody } from '../../common/zod';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { buildProvider, credentialsHint, type GatewayCredentials, type PaymentProvider } from './payment-provider';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
type GatewayRow = { id: string; tenantId: string; provider: string; environment: string; methods: string[]; credentialsEnc: string; credentialsHint: string; enabled: boolean; updatedAt: Date };

/** Resolves the payment gateway a business configured for itself. */
@Injectable()
export class GatewayService {
  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly db: DbService,
  ) {}

  private usable(row: GatewayRow | null): row is GatewayRow {
    return !!row && row.enabled && (row.provider !== 'mock' || this.cfg.PAYMENT_ALLOW_MOCK);
  }

  private provider(row: GatewayRow): PaymentProvider {
    const creds = JSON.parse(decrypt(row.credentialsEnc, this.cfg.MFA_ENCRYPTION_KEY)) as GatewayCredentials;
    return buildProvider(row.provider, row.environment, creds);
  }

  /** The tenant's active gateway inside a tenant transaction, or null (cash only). */
  async forTenant(tx: Tx): Promise<{ row: GatewayRow; provider: PaymentProvider } | null> {
    const row = (await tx.paymentGateway.findFirst()) as GatewayRow | null;
    return this.usable(row) ? { row, provider: this.provider(row) } : null;
  }

  /** For a webhook: the gateway named in the callback URL, found without a tenant context. */
  async forWebhook(gatewayId: string, providerCode: string): Promise<{ row: GatewayRow; provider: PaymentProvider } | null> {
    if (!/^[0-9a-f-]{36}$/i.test(gatewayId)) return null;
    const row = (await this.db.system.paymentGateway.findUnique({ where: { id: gatewayId } })) as GatewayRow | null;
    if (!this.usable(row) || row.provider !== providerCode) return null;
    return { row, provider: this.provider(row) };
  }

  /** Public summary for the POS (no secrets). */
  summary(g: { row: GatewayRow; provider: PaymentProvider } | null) {
    return g ? { code: g.provider.code, methods: g.provider.methods, sandbox: g.row.environment !== 'production' } : null;
  }

  webhookUrl(row: { id: string; provider: string }) {
    return `${(this.cfg.PUBLIC_URL ?? this.cfg.WEB_ORIGIN).replace(/\/$/, '')}/api/v1/payments/webhooks/${row.provider}/${row.id}`;
  }

  out(row: GatewayRow | null) {
    if (!row) return { configured: false as const, mockAllowed: this.cfg.PAYMENT_ALLOW_MOCK };
    return {
      configured: true as const,
      mockAllowed: this.cfg.PAYMENT_ALLOW_MOCK,
      id: row.id,
      provider: row.provider,
      environment: row.environment,
      methods: row.methods,
      enabled: row.enabled,
      active: this.usable(row),
      credentialsHint: row.credentialsHint,
      webhookUrl: this.webhookUrl(row),
      updatedAt: row.updatedAt,
    };
  }

  encryptCreds(c: GatewayCredentials) {
    return encrypt(JSON.stringify(c), this.cfg.MFA_ENCRYPTION_KEY);
  }
}

@ApiTags('payments')
@Controller('payment-gateway')
export class GatewayController {
  constructor(
    private readonly gw: GatewayService,
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get()
  @RequirePermissions('payments.settings')
  get(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => this.gw.out((await tx.paymentGateway.findFirst()) as GatewayRow | null));
  }

  /**
   * Choose the provider and store its credentials. Credentials are write-only: the API never
   * returns them, only a masked hint. Omitting credentials keeps the stored ones (same provider).
   */
  @Put()
  @RequirePermissions('payments.settings')
  @ApiZodBody(gatewayConfigSchema)
  put(@TenantAuthParam() auth: TenantAuth, @ZBody(gatewayConfigSchema) b: GatewayConfigInput, @Req() req: Request) {
    if (b.provider === 'mock' && !this.cfg.PAYMENT_ALLOW_MOCK) throw badRequest('MOCK_NOT_ALLOWED', 'Gateway uji tidak tersedia di server ini');
    return this.db.tenant(ctx(auth), async (tx) => {
      const prev = (await tx.paymentGateway.findFirst()) as GatewayRow | null;
      let enc: string;
      let hint: string;
      if (b.credentials) {
        enc = this.gw.encryptCreds(b.credentials);
        hint = credentialsHint(b.provider, b.credentials);
      } else if (prev && prev.provider === b.provider) {
        enc = prev.credentialsEnc;
        hint = prev.credentialsHint;
      } else {
        throw badRequest('CREDENTIALS_REQUIRED', 'Isi kredensial untuk provider ini', { fields: { credentials: 'Wajib diisi' } });
      }
      const data = { provider: b.provider, environment: b.environment, methods: ['qris'] as any, credentialsEnc: enc, credentialsHint: hint, enabled: b.enabled, updatedBy: auth.user.id };
      const row = prev
        ? await tx.paymentGateway.update({ where: { id: prev.id }, data })
        : await tx.paymentGateway.create({ data: { tenantId: auth.tenant.id, ...data } });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: prev ? 'payment_gateway.updated' : 'payment_gateway.created',
        entityType: 'payment_gateway',
        entityId: row.id,
        data: { provider: b.provider, environment: b.environment, enabled: b.enabled, credentialsChanged: !!b.credentials, from: prev ? { provider: prev.provider, environment: prev.environment, enabled: prev.enabled } : null },
        ip: clientIp(req),
      });
      return this.gw.out(row as GatewayRow);
    });
  }

  @Delete()
  @RequirePermissions('payments.settings')
  remove(@TenantAuthParam() auth: TenantAuth, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const prev = await tx.paymentGateway.findFirst();
      if (!prev) throw notFound('Gateway');
      await tx.paymentGateway.delete({ where: { id: prev.id } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'payment_gateway.removed', entityType: 'payment_gateway', entityId: prev.id, data: { provider: prev.provider }, ip: clientIp(req) });
      return this.gw.out(null);
    });
  }
}
