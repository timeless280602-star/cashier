import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidSignatureError, MidtransProvider, XenditProvider } from './payment-provider';

const reply = (status: number, body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
afterEach(() => vi.unstubAllGlobals());

describe('Midtrans adapter', () => {
  const SK = 'SB-Mid-server-TESTKEY123';
  const pid = '6c1a4f7e-0d55-4d0c-9a8b-1f2e3d4c5b6a';

  it('charges QRIS through Core API with Basic auth and our payment id as order_id', async () => {
    const f = reply(201, {
      status_code: '201',
      transaction_id: 'mt-trx-1',
      actions: [{ name: 'generate-qr-code', method: 'GET', url: 'https://api.sandbox.midtrans.com/v2/qris/mt-trx-1/qr-code' }],
      expiry_time: '2026-12-09 10:15:00',
    });
    vi.stubGlobal('fetch', f);
    const c = await new MidtransProvider(SK, 'sandbox').createCharge({ paymentId: pid, orderCode: 'K7Q2ZP', amount: 27_500, method: 'qris' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.sandbox.midtrans.com/v2/charge');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${SK}:`).toString('base64')}`);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ payment_type: 'qris', transaction_details: { order_id: pid, gross_amount: 27_500 } });
    expect(c).toEqual({ providerRef: 'mt-trx-1', display: { kind: 'qr_image', value: 'https://api.sandbox.midtrans.com/v2/qris/mt-trx-1/qr-code' }, expiresAt: '2026-12-09T03:15:00.000Z' });
  });

  it('production uses the live host; a refused charge throws', async () => {
    const f = reply(401, { status_code: '401', status_message: 'Unknown Merchant server_key/id' });
    vi.stubGlobal('fetch', f);
    await expect(new MidtransProvider(SK, 'production').createCharge({ paymentId: pid, orderCode: 'X', amount: 1000, method: 'qris' })).rejects.toThrow(/401/);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe('https://api.midtrans.com/v2/charge');
  });

  it('verifies notifications with SHA512(order_id+status_code+gross_amount+server key)', () => {
    const p = new MidtransProvider(SK, 'sandbox');
    const base = { order_id: pid, status_code: '200', gross_amount: '27500.00', transaction_status: 'settlement', transaction_id: 'mt-trx-1' };
    const sig = createHash('sha512').update(`${pid}20027500.00${SK}`).digest('hex');
    const ok = p.verifyWebhook({}, Buffer.from(JSON.stringify({ ...base, signature_key: sig })));
    expect(ok).toEqual({ eventId: 'mt-trx-1:settlement', reference: pid, status: 'succeeded', amount: 27_500 });
    expect(() => p.verifyWebhook({}, Buffer.from(JSON.stringify({ ...base, gross_amount: '1.00', signature_key: sig })))).toThrow(InvalidSignatureError);
    expect(() => p.verifyWebhook({}, Buffer.from(JSON.stringify({ ...base, signature_key: 'f'.repeat(128) })))).toThrow(InvalidSignatureError);
    const expire = { ...base, status_code: '407', transaction_status: 'expire' };
    const esig = createHash('sha512').update(`${pid}40727500.00${SK}`).digest('hex');
    expect(p.verifyWebhook({}, Buffer.from(JSON.stringify({ ...expire, signature_key: esig })))?.status).toBe('expired');
  });
});

describe('Xendit adapter', () => {
  const pid = '6c1a4f7e-0d55-4d0c-9a8b-1f2e3d4c5b6a';

  it('creates a dynamic QR (api-version 2022-07-31) with our payment id as reference_id', async () => {
    const f = reply(201, { id: 'qr_123', reference_id: pid, qr_string: '00020101021226...', status: 'ACTIVE', expires_at: '2026-12-09T03:15:00Z' });
    vi.stubGlobal('fetch', f);
    const c = await new XenditProvider('xnd_development_KEY1234567', 'cb-token-abcdefgh').createCharge({ paymentId: pid, orderCode: 'K7Q2ZP', amount: 27_500, method: 'qris' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.xendit.co/qr_codes');
    expect((init.headers as Record<string, string>)['api-version']).toBe('2022-07-31');
    expect(JSON.parse(String(init.body))).toMatchObject({ reference_id: pid, type: 'DYNAMIC', currency: 'IDR', amount: 27_500 });
    expect(c).toEqual({ providerRef: 'qr_123', display: { kind: 'qr', value: '00020101021226...' }, expiresAt: '2026-12-09T03:15:00Z' });
  });

  it('accepts callbacks only with the verification token', () => {
    const p = new XenditProvider('xnd_development_KEY1234567', 'cb-token-abcdefgh');
    const body = Buffer.from(JSON.stringify({ event: 'qr.payment', data: { id: 'qrpy_1', qr_id: 'qr_123', reference_id: pid, status: 'SUCCEEDED', amount: 27_500 } }));
    expect(() => p.verifyWebhook({}, body)).toThrow(InvalidSignatureError);
    expect(() => p.verifyWebhook({ 'x-callback-token': 'cb-token-WRONGxxx' }, body)).toThrow(InvalidSignatureError);
    expect(p.verifyWebhook({ 'x-callback-token': 'cb-token-abcdefgh' }, body)).toEqual({ eventId: 'qrpy_1', reference: pid, status: 'succeeded', amount: 27_500 });
    expect(p.verifyWebhook({ 'x-callback-token': 'cb-token-abcdefgh' }, Buffer.from(JSON.stringify({ event: 'qr.refund', data: {} })))).toBeNull();
  });
});
