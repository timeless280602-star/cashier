import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Gateway adapters. Every business (tenant) chooses its own provider and stores its own
 * credentials (see GatewayService); the POS and the sales service talk only to this interface.
 * Rules that hold for every adapter:
 *  - an electronic payment becomes `succeeded` only from a webhook whose signature verifies;
 *    there is no "mark as paid" path;
 *  - the webhook amount must equal the amount we asked for;
 *  - our payment id is the merchant reference sent to the provider, so a callback is matched to
 *    exactly one payment of the tenant that owns the gateway named in the callback URL.
 */
export type GatewayMethod = 'qris' | 'card' | 'ewallet' | 'va';
export interface ChargeRequest {
  paymentId: string;
  orderCode: string;
  amount: number;
  method: GatewayMethod;
}
export interface Charge {
  providerRef: string;
  /** what the POS shows: a QR string, a QR image URL, a VA number, a redirect URL */
  display: { kind: 'qr' | 'qr_image' | 'va' | 'redirect'; value: string };
  expiresAt: string;
}
export interface WebhookEvent {
  eventId: string;
  /** our payment id (merchant reference) */
  reference: string;
  status: 'succeeded' | 'failed' | 'expired' | 'pending';
  amount: number;
}
export interface PaymentProvider {
  readonly code: string;
  readonly methods: ReadonlyArray<GatewayMethod>;
  createCharge(req: ChargeRequest): Promise<Charge>;
  /** Throws InvalidSignatureError unless the request is authentic. Returns null for events we ignore. */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null;
}

export class InvalidSignatureError extends Error {}
export class GatewayRequestError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

const CHARGE_TTL_MIN = 15;
const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const basic = (user: string) => `Basic ${Buffer.from(`${user}:`).toString('base64')}`;
const parseBody = (raw: Buffer) => {
  try {
    return JSON.parse(raw.toString('utf8')) as Record<string, any>;
  } catch {
    throw new InvalidSignatureError('malformed body');
  }
};
/** "10000.00" → 10000; anything that is not a whole rupiah amount is refused. */
const rupiah = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(String(v));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) throw new InvalidSignatureError('bad amount');
  return n;
};

async function call(url: string, init: RequestInit & { timeoutMs?: number }): Promise<{ status: number; body: any }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 10_000) });
  } catch (e) {
    throw new GatewayRequestError(`network: ${(e as Error).message}`);
  }
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 500) };
  }
  return { status: res.status, body };
}

// ================================================================ mock (dev/test only)

/**
 * Local sandbox for development and automated tests; refused in production by config.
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
      display: { kind: req.method === 'va' ? 'va' : 'qr', value: req.method === 'va' ? `8808${req.amount}`.slice(0, 16) : `MOCKQRIS|${req.paymentId}|${req.amount}` },
      expiresAt: new Date(Date.now() + CHARGE_TTL_MIN * 60_000).toISOString(),
    };
  }

  sign(rawBody: string | Buffer): string {
    return `sha256=${createHmac('sha256', this.secret).update(rawBody).digest('hex')}`;
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent {
    const got = headers['x-tos-signature'];
    if (typeof got !== 'string' || !safeEqual(got, this.sign(rawBody))) throw new InvalidSignatureError('bad signature');
    const b = parseBody(rawBody);
    if (typeof b.eventId !== 'string' || typeof b.reference !== 'string' || !['succeeded', 'failed', 'expired'].includes(b.status) || !Number.isSafeInteger(b.amount))
      throw new InvalidSignatureError('malformed event');
    return { eventId: b.eventId, reference: b.reference, status: b.status, amount: b.amount };
  }
}

// ================================================================ Midtrans (Core API, QRIS)

/**
 * Midtrans Core API. Charge: POST /v2/charge with payment_type "qris", Basic auth with the
 * server key. Notification authenticity: signature_key = SHA512(order_id + status_code +
 * gross_amount + server key). Docs: docs.midtrans.com (QRIS reference, HTTP notification).
 */
export class MidtransProvider implements PaymentProvider {
  readonly code = 'midtrans';
  readonly methods = ['qris'] as const;
  private readonly base: string;
  constructor(
    private readonly serverKey: string,
    environment: 'sandbox' | 'production',
  ) {
    this.base = environment === 'production' ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  }

  async createCharge(req: ChargeRequest): Promise<Charge> {
    if (req.method !== 'qris') throw new GatewayRequestError(`method ${req.method} not supported`);
    const r = await call(`${this.base}/v2/charge`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: basic(this.serverKey) },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: { order_id: req.paymentId, gross_amount: req.amount },
        item_details: [{ id: req.orderCode, price: req.amount, quantity: 1, name: `Pesanan ${req.orderCode}` }],
        qris: { acquirer: 'gopay' },
        custom_expiry: { expiry_duration: CHARGE_TTL_MIN, unit: 'minute' },
      }),
    });
    const b = r.body ?? {};
    if (r.status >= 300 || !['200', '201'].includes(String(b.status_code)) || typeof b.transaction_id !== 'string')
      throw new GatewayRequestError(`midtrans charge failed: ${b.status_code ?? r.status} ${b.status_message ?? ''}`.trim(), r.status);
    const qrUrl = Array.isArray(b.actions) ? b.actions.find((a: any) => a?.name === 'generate-qr-code')?.url : undefined;
    const display: Charge['display'] =
      typeof b.qr_string === 'string' && b.qr_string ? { kind: 'qr', value: b.qr_string } : qrUrl ? { kind: 'qr_image', value: String(qrUrl) } : (() => {
        throw new GatewayRequestError('midtrans charge returned no QR');
      })();
    return { providerRef: b.transaction_id, display, expiresAt: typeof b.expiry_time === 'string' ? toIso(b.expiry_time) : new Date(Date.now() + CHARGE_TTL_MIN * 60_000).toISOString() };
  }

  signature(orderId: string, statusCode: string, grossAmount: string) {
    return createHash('sha512').update(`${orderId}${statusCode}${grossAmount}${this.serverKey}`).digest('hex');
  }

  verifyWebhook(_headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null {
    const b = parseBody(rawBody);
    const { order_id, status_code, gross_amount, signature_key, transaction_status, transaction_id, fraud_status } = b;
    if ([order_id, status_code, gross_amount, signature_key, transaction_status].some((v) => typeof v !== 'string')) throw new InvalidSignatureError('malformed notification');
    if (!safeEqual(signature_key, this.signature(order_id, status_code, gross_amount))) throw new InvalidSignatureError('bad signature');
    const map: Record<string, WebhookEvent['status']> = { settlement: 'succeeded', capture: 'succeeded', pending: 'pending', expire: 'expired', deny: 'failed', cancel: 'failed', failure: 'failed' };
    let status = map[transaction_status];
    if (!status) return null; // refund/partial_refund/authorize: not used by this integration
    if (transaction_status === 'capture' && fraud_status && fraud_status !== 'accept') status = 'pending';
    return { eventId: `${transaction_id ?? order_id}:${transaction_status}`, reference: order_id, status, amount: rupiah(gross_amount.replace(/\.00$/, '')) };
  }
}

/** Midtrans returns "2026-12-09 10:15:00" in WIB. */
function toIso(s: string) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(s);
  return m ? new Date(`${m[1]}T${m[2]}+07:00`).toISOString() : new Date(s).toISOString();
}

// ================================================================ Xendit (QR codes API 2022-07-31)

/**
 * Xendit QR codes. Create: POST https://api.xendit.co/qr_codes with header api-version 2022-07-31,
 * Basic auth with the secret key. Callbacks carry `x-callback-token`, compared with the
 * verification token from the Xendit dashboard. Test vs live is decided by the key itself.
 */
export class XenditProvider implements PaymentProvider {
  readonly code = 'xendit';
  readonly methods = ['qris'] as const;
  constructor(
    private readonly secretKey: string,
    private readonly callbackToken: string,
  ) {}

  async createCharge(req: ChargeRequest): Promise<Charge> {
    if (req.method !== 'qris') throw new GatewayRequestError(`method ${req.method} not supported`);
    const expiresAt = new Date(Date.now() + CHARGE_TTL_MIN * 60_000).toISOString();
    const r = await call('https://api.xendit.co/qr_codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-version': '2022-07-31', Authorization: basic(this.secretKey) },
      body: JSON.stringify({ reference_id: req.paymentId, type: 'DYNAMIC', currency: 'IDR', amount: req.amount, expires_at: expiresAt, metadata: { order_code: req.orderCode } }),
    });
    const b = r.body ?? {};
    if (r.status >= 300 || typeof b.id !== 'string' || typeof b.qr_string !== 'string')
      throw new GatewayRequestError(`xendit create QR failed: ${b.error_code ?? r.status} ${b.message ?? ''}`.trim(), r.status);
    return { providerRef: b.id, display: { kind: 'qr', value: b.qr_string }, expiresAt: typeof b.expires_at === 'string' ? b.expires_at : expiresAt };
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null {
    const token = headers['x-callback-token'];
    if (typeof token !== 'string' || !safeEqual(token, this.callbackToken)) throw new InvalidSignatureError('bad callback token');
    const b = parseBody(rawBody);
    if (b.event !== 'qr.payment' || typeof b.data !== 'object' || !b.data) return null;
    const d = b.data;
    if (typeof d.id !== 'string' || typeof d.reference_id !== 'string' || typeof d.status !== 'string') throw new InvalidSignatureError('malformed callback');
    const status: WebhookEvent['status'] = d.status === 'SUCCEEDED' ? 'succeeded' : d.status === 'FAILED' ? 'failed' : 'pending';
    return { eventId: d.id, reference: d.reference_id, status, amount: rupiah(d.amount) };
  }
}

// ================================================================ registry

export type GatewayCredentials = { serverKey?: string; secretKey?: string; callbackToken?: string; secret?: string };

export function buildProvider(provider: string, environment: string, creds: GatewayCredentials): PaymentProvider {
  switch (provider) {
    case 'midtrans':
      return new MidtransProvider(creds.serverKey!, environment === 'production' ? 'production' : 'sandbox');
    case 'xendit':
      return new XenditProvider(creds.secretKey!, creds.callbackToken!);
    case 'mock':
      return new MockProvider(creds.secret!);
    default:
      throw new Error(`unknown provider ${provider}`);
  }
}

/** Shown to the owner instead of the secret itself. */
export function credentialsHint(provider: string, creds: GatewayCredentials): string {
  const tail = (s?: string) => (s ? `••••${s.slice(-4)}` : '—');
  if (provider === 'midtrans') return `Server key ${tail(creds.serverKey)}`;
  if (provider === 'xendit') return `Secret key ${tail(creds.secretKey)} · token ${tail(creds.callbackToken)}`;
  return `Secret ${tail(creds.secret)}`;
}
