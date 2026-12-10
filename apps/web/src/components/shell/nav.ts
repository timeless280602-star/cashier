import { Armchair, BarChart3, BookOpen, Boxes, QrCode, Building2, CalendarClock, ChefHat, ClipboardList, Contact, FlaskConical, Gauge, KeyRound, Landmark, MonitorSmartphone, ReceiptText, Settings, ShieldCheck, Store, TicketPercent, Truck, Users } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: typeof Gauge;
  /** shown when the member has this permission (or any of these) */
  perm?: string | string[];
  /** sidebar section heading; items keep this order */
  group?: string;
}

export const NAV: NavItem[] = [
  { href: '/app', label: 'Ringkasan', icon: Gauge, group: 'Operasional' },
  { href: '/app/insight', label: 'Analitik', icon: BarChart3, perm: 'insight.read', group: 'Operasional' },
  { href: '/app/orders', label: 'Pesanan', icon: ReceiptText, perm: 'sales.read', group: 'Operasional' },
  { href: '/app/reservations', label: 'Reservasi', icon: CalendarClock, perm: 'reservations.manage', group: 'Operasional' },
  { href: '/app/catalog', label: 'Katalog', icon: BookOpen, perm: 'catalog.manage', group: 'Menu & stok' },
  { href: '/app/recipes', label: 'Resep & HPP', icon: FlaskConical, perm: 'recipes.manage', group: 'Menu & stok' },
  { href: '/app/stock', label: 'Stok', icon: Boxes, perm: 'inventory.read', group: 'Menu & stok' },
  { href: '/app/customers', label: 'Pelanggan & poin', icon: Contact, perm: ['customers.read', 'loyalty.manage'], group: 'Pelanggan' },
  { href: '/app/promotions', label: 'Promo & voucher', icon: TicketPercent, perm: ['promotions.manage', 'customers.read'], group: 'Pelanggan' },
  { href: '/app/purchasing', label: 'Pembelian', icon: Truck, perm: 'purchasing.read', group: 'Uang' },
  { href: '/app/finance', label: 'Keuangan', icon: Landmark, perm: ['finance.read', 'finance.expense'], group: 'Uang' },
  { href: '/app/outlets', label: 'Outlet', icon: Store, group: 'Outlet' },
  { href: '/app/floor', label: 'Denah meja', icon: Armchair, perm: 'floor.manage', group: 'Outlet' },
  { href: '/app/self-order', label: 'QR self-order', icon: QrCode, perm: 'floor.manage', group: 'Outlet' },
  { href: '/app/kitchen', label: 'Dapur & stasiun', icon: ChefHat, perm: 'floor.manage', group: 'Outlet' },
  { href: '/app/devices', label: 'Perangkat', icon: MonitorSmartphone, perm: 'device.manage', group: 'Outlet' },
  { href: '/app/staff', label: 'Staf', icon: Users, perm: 'member.read', group: 'Bisnis & akses' },
  { href: '/app/roles', label: 'Role & izin', icon: KeyRound, perm: 'member.read', group: 'Bisnis & akses' },
  { href: '/app/audit', label: 'Audit log', icon: ClipboardList, perm: 'audit.read', group: 'Bisnis & akses' },
  { href: '/app/settings', label: 'Pengaturan bisnis', icon: Settings, perm: 'tenant.settings.manage', group: 'Bisnis & akses' },
  { href: '/app/security', label: 'Keamanan akun', icon: ShieldCheck, group: 'Bisnis & akses' },
];

export const PLATFORM_NAV: NavItem = { href: '/platform', label: 'Platform admin', icon: Building2, group: 'Platform' };
