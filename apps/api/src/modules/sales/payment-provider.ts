import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../../config';

/**
 * Gateway adapter. The POS and the sales service talk only to this interface, so the real
 * provider (Midtrans, Xendit, ...) can be added later without touching the POS.
 * Rules that hold for every adapter:
 *  - an electronic payment becomes `succeeded` only from a webhook whose signature verifies,
 *    or from a status query to the provider; there is no "mark as paid" path;
 *  - the webhook amount must equal the amount we asked for.
 */
export interface ChargeRequest {
  paymentId: string;
  orderCode: string;
  amount: number;
  method: 'qris' | 'card' | 'ewallet' | 'va';
}
export interface Charge {
  providerRef: string;
  /** what the POS shows: a QR string, a VA number, a redirect URL */
  display: { kind: 'qr' | 'va' | 'redirect'; value: string };
  expiresAt: string;
}
export interface WebhookEvent {
  eventId: string;
  providerRef: string;
  status: 'succeeded' | 'failed' | 'expired';
  amount: number;
}
export interface PaymentProvider {
  readonly code: string;
  readonly methods: ReadonlyArray<ChargeRequest['method']>;
  createCharge(req: ChargeRequest): Promise<Charge>;
  /** Throws InvalidSignatureError unless the request is authentic. */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent;
}

export class InvalidSignatureError extends Error {}

/**
 * Local sandbox used in development and tests only (config refuses it in production).
 * Signs webhooks with HMAC-SHA256 over the raw body: header `x-tos-signature: sha256=<hex>`.
 */
export class MockProvider implements PaymentProvider {
  readonly code = 'mock';
  readonly methods = ['qris', 'card', 'ewallet', 'va'] as const;
  constructor(private readonly secret: string) {}

  async createCharge(req: ChargeRequest): Promise<Charge> {
    const providerRef = `mock_${randomBytes(10).toString('hex')}`;
    return {
      providerRef,
      display: { kind: req.method === 'va' ? 'va' : 'qr', value: req.method === 'va' ? `8808${req.amount}`.slice(0, 16) : `MOCKQRIS|${providerRef}|${req.amount}` },
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    };
  }

  sign(rawBody: string | Buffer): string {
    return `sha256=${createHmac('sha256', this.secret).update(rawBody).digest('hex')}`;
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent {
    const got = headers['x-tos-signature'];
    if (typeof got !== 'string') throw new InvalidSignatureError('missing signature');
    const want = this.sign(rawBody);
    const a = Buffer.from(got);
    const b = Buffer.from(want);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new InvalidSignatureError('bad signature');
    const body = JSON.parse(rawBody.toString('utf8'));
    if (typeof body.eventId !== 'string' || typeof body.providerRef !== 'string' || !['succeeded', 'failed', 'expired'].includes(body.status) || !Number.isSafeInteger(body.amount))
      throw new InvalidSignatureError('malformed event');
    return { eventId: body.eventId, providerRef: body.providerRef, status: body.status, amount: body.amount };
  }
}

@Injectable()
export class PaymentGateway {
  readonly provider: PaymentProvider | null;
  constructor(@Inject(CONFIG) cfg: AppConfig) {
    this.provider = cfg.PAYMENT_PROVIDER === 'mock' && cfg.PAYMENT_MOCK_SECRET ? new MockProvider(cfg.PAYMENT_MOCK_SECRET) : null;
  }
  get(code: string): PaymentProvider | null {
    return this.provider && this.provider.code === code ? this.provider : null;
  }
}
