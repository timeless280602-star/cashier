import { Controller, HttpCode, Logger, Param, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Prisma } from '@tenant-os/db';
import type { Request } from 'express';
import { Public } from '../../common/auth-context';
import { AppError, notFound } from '../../common/errors';
import { DbService } from '../../infra/db.service';
import { GatewayService } from './gateway.service';
import { InvalidSignatureError } from './payment-provider';
import { isUniqueViolation, SalesService } from './sales.service';

/**
 * Gateway callbacks. Public route (no session), exempt from the Origin check, authenticated
 * only by the provider's signature over the raw body. Every call is stored, valid or not.
 */
@ApiExcludeController()
@Controller('payments/webhooks')
export class WebhooksController {
  private readonly log = new Logger('Webhooks');
  constructor(
    private readonly gateway: GatewayService,
    private readonly sales: SalesService,
    private readonly db: DbService,
  ) {}

  @Post(':provider/:gatewayId')
  @Public()
  @HttpCode(200)
  async receive(@Param('provider') code: string, @Param('gatewayId') gatewayId: string, @Req() req: Request & { rawBody?: Buffer }) {
    const g = await this.gateway.forWebhook(gatewayId, code);
    if (!g) throw notFound('Gateway');
    const provider = g.provider;
    const raw = req.rawBody ?? Buffer.from('');
    let payload: Prisma.InputJsonValue;
    try {
      payload = JSON.parse(raw.toString('utf8') || 'null') ?? {};
    } catch {
      payload = { unparseable: raw.toString('utf8').slice(0, 2000) };
    }
    let ev;
    try {
      ev = provider.verifyWebhook(req.headers, raw);
    } catch (e) {
      if (!(e instanceof InvalidSignatureError)) throw e;
      await this.db.system.paymentWebhookEvent.create({ data: { provider: code, gatewayId, signatureValid: false, payload, outcome: 'rejected' } });
      this.log.warn(`rejected ${code} webhook: ${e.message}`);
      throw new AppError(401, 'INVALID_SIGNATURE', 'Tanda tangan webhook tidak valid');
    }
    if (!ev) {
      await this.db.system.paymentWebhookEvent.create({ data: { provider: code, gatewayId, signatureValid: true, payload, outcome: 'ignored' } });
      return { ok: true, outcome: 'ignored' };
    }
    let rowId: bigint;
    try {
      rowId = (await this.db.system.paymentWebhookEvent.create({ data: { provider: code, gatewayId, eventId: ev.eventId, signatureValid: true, payload } })).id;
    } catch (e) {
      if (isUniqueViolation(e)) return { ok: true, outcome: 'duplicate' };
      throw e;
    }
    const outcome = await this.sales.applyWebhook(g.row, ev);
    await this.db.system.paymentWebhookEvent.update({ where: { id: rowId }, data: { outcome, processedAt: new Date() } });
    return { ok: true, outcome };
  }
}
