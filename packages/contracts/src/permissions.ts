/**
 * Permission catalogue. Only permissions that guard implemented features are listed;
 * each phase adds its own. Codes are stored on roles as text[] and checked server-side.
 */
export const PERMISSIONS = {
  'tenant.settings.manage': 'Ubah profil dan pengaturan bisnis',
  'outlet.manage': 'Tambah, ubah, dan arsipkan outlet',
  'member.read': 'Lihat daftar staf',
  'member.manage': 'Undang staf, ubah role, outlet, status, dan PIN',
  'role.manage': 'Buat dan ubah role',
  'device.manage': 'Daftarkan dan cabut perangkat POS/KDS',
  'audit.read': 'Lihat audit log',
  'pos.access': 'Masuk ke POS dengan PIN',
  'kds.access': 'Masuk ke KDS dengan PIN',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export function isPermission(value: string): value is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

export interface RoleTemplate {
  key: string;
  name: string;
  permissions: Permission[];
  allOutletsByDefault: boolean;
}

/** System roles created for every new tenant. `owner` cannot be edited or deleted. */
export const ROLE_TEMPLATES: RoleTemplate[] = [
  { key: 'owner', name: 'Business Owner', permissions: [...ALL_PERMISSIONS], allOutletsByDefault: true },
  {
    key: 'outlet_manager',
    name: 'Outlet Manager',
    permissions: ['member.read', 'device.manage', 'audit.read', 'pos.access', 'kds.access'],
    allOutletsByDefault: false,
  },
  { key: 'cashier', name: 'Cashier', permissions: ['pos.access'], allOutletsByDefault: false },
  { key: 'barista', name: 'Barista', permissions: ['kds.access'], allOutletsByDefault: false },
  { key: 'kitchen_staff', name: 'Kitchen Staff', permissions: ['kds.access'], allOutletsByDefault: false },
  { key: 'waiter', name: 'Waiter', permissions: ['pos.access'], allOutletsByDefault: false },
  { key: 'inventory_staff', name: 'Inventory Staff', permissions: [], allOutletsByDefault: false },
  { key: 'finance_staff', name: 'Finance Staff', permissions: [], allOutletsByDefault: true },
  { key: 'auditor', name: 'Auditor', permissions: ['member.read', 'audit.read'], allOutletsByDefault: true },
];

/** True when `granted` contains every permission in `requested` (used to block privilege escalation). */
export function coversPermissions(granted: readonly string[], requested: readonly string[]): boolean {
  const set = new Set(granted);
  return requested.every((p) => set.has(p));
}
