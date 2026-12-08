import { BookOpen, Building2, ClipboardList, Gauge, KeyRound, MonitorSmartphone, ReceiptText, Settings, ShieldCheck, Store, Users } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: typeof Gauge;
  perm?: string;
}

export const NAV: NavItem[] = [
  { href: '/app', label: 'Ringkasan', icon: Gauge },
  { href: '/app/orders', label: 'Pesanan', icon: ReceiptText, perm: 'sales.read' },
  { href: '/app/catalog', label: 'Katalog', icon: BookOpen, perm: 'catalog.manage' },
  { href: '/app/outlets', label: 'Outlet', icon: Store },
  { href: '/app/staff', label: 'Staf', icon: Users, perm: 'member.read' },
  { href: '/app/roles', label: 'Role & izin', icon: KeyRound, perm: 'member.read' },
  { href: '/app/devices', label: 'Perangkat', icon: MonitorSmartphone, perm: 'device.manage' },
  { href: '/app/audit', label: 'Audit log', icon: ClipboardList, perm: 'audit.read' },
  { href: '/app/settings', label: 'Pengaturan bisnis', icon: Settings, perm: 'tenant.settings.manage' },
  { href: '/app/security', label: 'Keamanan akun', icon: ShieldCheck },
];

export const PLATFORM_NAV: NavItem = { href: '/platform', label: 'Platform admin', icon: Building2 };
