/** Thin fetch wrapper for the TENANT OS API. Errors arrive as { error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { fields?: Record<string, string>; retryAfterSec?: number },
  ) {
    super(message);
  }
}

/** The server could not be reached at all (no network, or the proxy in front of the API is down). */
export const NETWORK = 'NETWORK';
export const isNetworkError = (e: unknown) => e instanceof ApiError && e.code === NETWORK;

/** Phase 8: whether the last request reached the server; the till switches to offline selling on this. */
type Reach = (ok: boolean) => void;
const reachListeners = new Set<Reach>();
export function onReach(f: Reach) {
  reachListeners.add(f);
  return () => void reachListeners.delete(f);
}
export function reportReach(ok: boolean) {
  for (const f of reachListeners) f(ok);
}

/** fetch that turns "no answer" (offline, gateway down) into ApiError NETWORK and reports reachability. */
export async function reach(input: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch {
    reportReach(false);
    throw new ApiError(0, NETWORK, 'Tidak ada koneksi ke server');
  }
  // the web server answers but the API behind it does not
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    reportReach(false);
    throw new ApiError(res.status, NETWORK, 'Server tidak dapat dihubungi');
  }
  reportReach(true);
  return res;
}

async function request<T>(method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<T> {
  const res = await reach(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json', ...extra } : extra,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // an HTML error page from a proxy: no JSON error body
  }
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Terjadi kesalahan', e.details);
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b?: unknown, headers?: Record<string, string>) => request<T>('POST', p, b ?? {}, headers),
  patch: <T>(p: string, b: unknown) => request<T>('PATCH', p, b),
  put: <T>(p: string, b: unknown) => request<T>('PUT', p, b),
  del: <T>(p: string) => request<T>('DELETE', p),
};

export function qs(params: Record<string, string | number | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : '';
}

// ---------------------------------------------------------------- types returned by the API
export interface Me {
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean; mfaEnabled: boolean; preferences?: import('@tenant-os/contracts').UserPreferences };
  mfaPending?: boolean;
  device: { id: string; outletId: string } | null;
  tenant: null | {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    locale: string;
    brandColor: string;
    logoUrl?: string | null;
    plan: { code: string; name: string };
    role: { key: string };
    /** Phase 8: stamped on offline sales */
    membershipId: string;
    permissions: string[];
    allOutlets: boolean;
    outlets: { id: string; name: string; code: string }[];
  };
  memberships: { tenantId: string; tenantName: string; tenantStatus: string; roleName: string }[];
}
export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}
export interface Outlet {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  status: 'active' | 'archived';
  memberCount: number;
  deviceCount: number;
}
export interface Role {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
}
export interface Member {
  id: string;
  status: 'active' | 'suspended';
  allOutlets: boolean;
  hasPin: boolean;
  isSelf: boolean;
  user: { id: string; name: string; email: string; mfaEnabled: boolean };
  role: { id: string; key: string; name: string };
  outlets: { id: string; name: string; code: string }[];
}
export interface Invitation {
  id: string;
  email: string;
  expiresAt: string;
  expired: boolean;
  allOutlets: boolean;
  outletIds: string[];
  role: { id: string; name: string };
}
export interface Device {
  id: string;
  name: string;
  type: 'pos' | 'kds';
  stationId: string | null;
  status: 'pending' | 'active' | 'revoked';
  lastSeenAt: string | null;
  activationExpiry: string | null;
  outlet: { id: string; name: string; code: string };
}
export interface AuditItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  data: unknown;
  ip: string | null;
  deviceId: string | null;
  createdAt: string;
  actor: { id: string; name: string; email: string } | null;
}
