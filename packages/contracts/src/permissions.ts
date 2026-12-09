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
  'catalog.manage': 'Kelola kategori, menu, varian/modifier, dan harga outlet',
  'catalog.availability': 'Tandai menu habis atau tersedia',
  'sales.read': 'Lihat pesanan dan pembayaran',
  'sales.discount': 'Beri diskon manual',
  'sales.void': 'Batalkan pesanan yang belum dibayar',
  'sales.refund': 'Setujui refund',
  'sales.settings': 'Atur pajak, service, dan alur pesanan outlet',
  'sales.review': 'Tinjau transaksi offline yang ditandai',
  'pos.drawer': 'Buka laci kas, buka dan tutup sesi laci di kasir',
  'cash.manage': 'Kas masuk/keluar dari laci dan setujui selisih kas',
  'payments.settings': 'Pilih payment gateway dan simpan kredensialnya',
  'floor.manage': 'Kelola stasiun dapur, area, meja, dan denah',
  'reservations.manage': 'Catat dan ubah reservasi',
  'inventory.read': 'Lihat stok, pergerakan, dan nilai persediaan',
  'inventory.manage': 'Kelola bahan, satuan, gudang, dan batas restock',
  'inventory.receive': 'Catat penerimaan barang dan saldo awal',
  'inventory.adjust': 'Catat waste dan koreksi stok',
  'inventory.count': 'Buat dan isi opname',
  'inventory.transfer': 'Minta, kirim, dan terima transfer stok',
  'inventory.approve': 'Setujui transfer dan posting hasil opname',
  'recipes.manage': 'Kelola resep dan lihat HPP',
  'purchasing.read': 'Lihat pemasok, pesanan pembelian, dan tagihan',
  'purchasing.manage': 'Kelola pemasok, buat pesanan pembelian, dan catat retur',
  'purchasing.approve': 'Setujui pesanan pembelian',
  'finance.read': 'Lihat laporan keuangan, jurnal, dan buku besar',
  'finance.expense': 'Catat biaya operasional dan kas kecil',
  'finance.manage': 'Kelola akun, bayar tagihan, pindah kas/bank, dan jurnal manual',
  'finance.close': 'Tutup buku periode',
  'customers.read': 'Lihat pelanggan, poin, dan ulasan',
  'customers.manage': 'Ubah data pelanggan, sesuaikan poin, dan hapus data pelanggan',
  'loyalty.manage': 'Atur program poin, tier, hadiah, dan referral',
  'promotions.manage': 'Kelola promo dan voucher',
  'reviews.moderate': 'Sembunyikan atau tampilkan ulasan',
  'insight.read': 'Lihat dashboard dan analitik penjualan, menu, pelanggan, dan prakiraan',
  'data.export': 'Ekspor laporan ke CSV, Excel, dan PDF',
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
    permissions: [
      'member.read',
      'device.manage',
      'audit.read',
      'pos.access',
      'kds.access',
      'catalog.manage',
      'catalog.availability',
      'sales.read',
      'sales.discount',
      'sales.void',
      'sales.refund',
      'sales.settings',
      'sales.review',
      'pos.drawer',
      'cash.manage',
      'floor.manage',
      'reservations.manage',
      'inventory.read',
      'inventory.manage',
      'inventory.receive',
      'inventory.adjust',
      'inventory.count',
      'inventory.transfer',
      'inventory.approve',
      'recipes.manage',
      'purchasing.read',
      'purchasing.manage',
      'purchasing.approve',
      'finance.expense',
      'customers.read',
      'customers.manage',
      'reviews.moderate',
      'insight.read',
      'data.export',
    ],
    allOutletsByDefault: false,
  },
  { key: 'cashier', name: 'Cashier', permissions: ['pos.access', 'pos.drawer', 'catalog.availability', 'reservations.manage'], allOutletsByDefault: false },
  { key: 'barista', name: 'Barista', permissions: ['kds.access', 'catalog.availability'], allOutletsByDefault: false },
  { key: 'kitchen_staff', name: 'Kitchen Staff', permissions: ['kds.access', 'catalog.availability'], allOutletsByDefault: false },
  { key: 'waiter', name: 'Waiter', permissions: ['pos.access', 'reservations.manage'], allOutletsByDefault: false },
  {
    key: 'inventory_staff',
    name: 'Inventory Staff',
    permissions: [
      'inventory.read',
      'inventory.receive',
      'inventory.adjust',
      'inventory.count',
      'inventory.transfer',
      'purchasing.read',
      'purchasing.manage',
    ],
    allOutletsByDefault: false,
  },
  {
    key: 'finance_staff',
    name: 'Finance Staff',
    permissions: ['sales.read', 'sales.review', 'cash.manage', 'inventory.read', 'purchasing.read', 'finance.read', 'finance.expense', 'finance.manage', 'insight.read', 'data.export'],
    allOutletsByDefault: true,
  },
  {
    key: 'auditor',
    name: 'Auditor',
    permissions: ['member.read', 'audit.read', 'sales.read', 'inventory.read', 'purchasing.read', 'finance.read', 'customers.read', 'insight.read', 'data.export'],
    allOutletsByDefault: true,
  },
];

/** True when `granted` contains every permission in `requested` (used to block privilege escalation). */
export function coversPermissions(granted: readonly string[], requested: readonly string[]): boolean {
  const set = new Set(granted);
  return requested.every((p) => set.has(p));
}
