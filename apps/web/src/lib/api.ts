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

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Terjadi kesalahan', e.details);
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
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
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean; mfaEnabled: boolean };
  mfaPending?: boolean;
  device: { id: string; outletId: string } | null;
  tenant: null | {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    locale: string;
    brandColor: string;
    plan: { code: string; name: string };
    role: { key: string };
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
