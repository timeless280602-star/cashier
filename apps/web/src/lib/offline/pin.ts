'use client';
import { idb, idbAvailable } from './idb';

/**
 * Offline PIN check. When staff sign in with their PIN while online, the till keeps a PBKDF2-SHA256 verifier of that
 * PIN (random salt, 150 000 rounds), never the PIN itself. While offline, only staff with a verifier can open the
 * till. Verifiers expire after 14 days and are wiped when the device is revoked.
 *
 * Known limit (in the Phase 8 report): a 6-digit PIN has a million combinations, so someone who copies the
 * browser's storage could find a PIN offline with enough computing time. It protects the till against the next
 * person at the counter, the same as the online PIN pad; the server still records who sold what for review.
 */
const ITERATIONS = 150_000;
const TTL_MS = 14 * 86_400_000;
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;

export interface PinVerifier {
  membershipId: string;
  deviceId: string;
  name: string;
  roleName: string;
  permissions: string[];
  salt: string;
  hash: string;
  iterations: number;
  savedAt: number;
}

const b64 = (u: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(u instanceof Uint8Array ? u : new Uint8Array(u))));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pin: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, 256);
}

export const offlinePinSupported = () => idbAvailable() && typeof crypto !== 'undefined' && !!crypto.subtle;

/** After a successful online PIN sign-in: keep a verifier so this person can open the till offline. */
export async function rememberPin(v: Omit<PinVerifier, 'salt' | 'hash' | 'iterations' | 'savedAt'>, pin: string) {
  if (!offlinePinSupported()) return;
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await derive(pin, salt, ITERATIONS);
    await idb.put('pins', { ...v, salt: b64(salt), hash: b64(hash), iterations: ITERATIONS, savedAt: Date.now() } satisfies PinVerifier);
  } catch {
    /* offline sign-in simply stays unavailable for this person */
  }
}

export async function offlineStaff(deviceId: string): Promise<PinVerifier[]> {
  if (!offlinePinSupported()) return [];
  try {
    const all = await idb.all<PinVerifier>('pins');
    return all.filter((v) => v.deviceId === deviceId && Date.now() - v.savedAt < TTL_MS);
  } catch {
    return [];
  }
}

type Fail = { n: number; until: number };
const failKey = (id: string) => `pinfail:${id}`;

/** Verifies a PIN offline. Five wrong PINs lock that person out of offline sign-in for five minutes. */
export async function checkPin(deviceId: string, membershipId: string, pin: string): Promise<{ ok: true; v: PinVerifier } | { ok: false; message: string }> {
  const v = (await offlineStaff(deviceId)).find((x) => x.membershipId === membershipId);
  if (!v) return { ok: false, message: 'Belum bisa masuk offline: masuk sekali dengan PIN saat online di kasir ini.' };
  const f = ((await idb.get<Fail>('kv', failKey(membershipId))) ?? { n: 0, until: 0 }) as Fail;
  if (f.until > Date.now()) return { ok: false, message: `Terlalu banyak PIN salah. Coba lagi dalam ${Math.ceil((f.until - Date.now()) / 60_000)} menit.` };
  const hash = b64(await derive(pin, unb64(v.salt), v.iterations));
  if (hash !== v.hash) {
    const n = f.until && f.until <= Date.now() ? 1 : f.n + 1;
    await idb.put('kv', { n, until: n >= MAX_FAILURES ? Date.now() + LOCK_MS : 0 }, failKey(membershipId));
    return { ok: false, message: 'PIN salah' };
  }
  await idb.del('kv', failKey(membershipId));
  return { ok: true, v };
}

/** The device was revoked or re-activated: nobody may open it offline with what it remembered. */
export async function forgetPins() {
  if (!idbAvailable()) return;
  try {
    await idb.clear('pins');
  } catch {
    /* nothing stored */
  }
}

// ---------------------------------------------------------------- who is selling while offline (this tab only)
export interface OfflineOperator {
  membershipId: string;
  name: string;
  roleName: string;
  permissions: string[];
  since: number;
}
const OP_KEY = 'tos:pos:offline-op';
export function getOfflineOperator(deviceId: string): OfflineOperator | null {
  try {
    const raw = sessionStorage.getItem(`${OP_KEY}:${deviceId}`);
    return raw ? (JSON.parse(raw) as OfflineOperator) : null;
  } catch {
    return null;
  }
}
export function setOfflineOperator(deviceId: string, op: OfflineOperator | null) {
  try {
    if (op) sessionStorage.setItem(`${OP_KEY}:${deviceId}`, JSON.stringify(op));
    else sessionStorage.removeItem(`${OP_KEY}:${deviceId}`);
  } catch {
    /* in memory only */
  }
}
