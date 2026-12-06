import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, hashSecret, newActivationCode, sha256, verifySecret } from './crypto';

const KEY = 'a'.repeat(64);

describe('crypto', () => {
  it('argon2id hashes verify and reject', async () => {
    const h = await hashSecret('rahasia-123');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await verifySecret(h, 'rahasia-123')).toBe(true);
    expect(await verifySecret(h, 'rahasia-124')).toBe(false);
    expect(await verifySecret('not-a-hash', 'x')).toBe(false);
  });
  it('AES-GCM round-trips and detects tampering', () => {
    const c = encrypt('JBSWY3DPEHPK3PXP', KEY);
    expect(decrypt(c, KEY)).toBe('JBSWY3DPEHPK3PXP');
    const parts = c.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decrypt(parts.join('.'), KEY)).toThrow();
    expect(() => decrypt(c, 'b'.repeat(64))).toThrow();
  });
  it('activation codes avoid ambiguous characters', () => {
    for (let i = 0; i < 200; i++) expect(newActivationCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
  it('sha256 is stable hex', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
