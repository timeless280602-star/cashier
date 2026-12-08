# Laporan Phase 2 — Penjualan (katalog, POS, pembayaran, struk, void/refund)

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (di atas redesign konsep A) · Status: **menunggu review & persetujuan**. Belum ada deploy ke VPS.

## Selesai (dengan bukti tes)

| Area | Isi |
|---|---|
| Hitung harga | Paket baru `packages/domain`: satu mesin hitung untuk POS dan server. Uang integer rupiah, diskon item → diskon order → service → pajak, pembulatan dialokasikan ke baris (largest remainder), kembalian, saran nominal tunai |
| Katalog | Kategori, menu (SKU, harga dasar, deskripsi, status), grup varian/pilihan (wajib/opsional, min/maks, selisih harga, default, habis per pilihan), harga & tampil/habis per outlet, foto menu (diunggah, dipotong 4:3, dikompres WebP 960×720 + thumbnail, metadata EXIF dibuang) |
| Pajak & service | Per outlet: nama & tarif pajak, pajak atas subtotal atau subtotal+service, tarif service per tipe pesanan, kirim ke dapur "setelah lunas" atau "saat dibuat", teks atas/bawah struk. Pesanan menyimpan tarif yang berlaku saat dibuat |
| Pesanan | Nomor `#0001` per outlet per hari, kode pendek acak 6 karakter (siap untuk scan self-order Phase 3b), channel `pos`/`self_order`, dine-in/takeaway/delivery/pickup, meja, nama pelanggan, catatan per item, snapshot harga. Server menolak jika total POS ≠ total server (`TOTAL_MISMATCH`) dan mengulang `clientRef` yang sama mengembalikan pesanan yang sama |
| Diskon | Diskon item & order (persen/nominal). Kasir tanpa izin diskon → minta PIN manager di layar (disetujui di server, tercatat di audit) |
| Pembayaran | Tunai (kembalian, bayar sebagian/split), idempotensi `Idempotency-Key` (dikirim 2× = 1 pembayaran, juga saat bersamaan). Adapter gateway + provider mock bertanda tangan HMAC untuk QRIS; webhook palsu ditolak; QRIS tidak bisa ditandai lunas manual. Provider asli belum dipilih |
| Void & refund | Void hanya sebelum ada pembayaran, wajib alasan. Refund tunai sebagian → *Refund sebagian*, sisanya → *Direfund*, tidak pernah melebihi yang dibayar; kasir butuh PIN manager |
| Status pesanan | Menunggu dibuat → Diproses → Siap diambil → Selesai, hanya maju satu langkah dan hanya setelah pesanan masuk dapur |
| Outbox | Event `order.created/paid/refunded/cancelled/fulfillment_changed` ditulis dalam transaksi yang sama (worker pengirimnya Phase 5) |
| POS (konsep A) | Contact sheet menu + daftar, kategori, cari, sheet varian, rail pesanan, editor baris, diskon, bayar tunai (keypad, uang pas, nominal cepat), QRIS via gateway (jika aktif), struk + tiket dapur (cetak browser), simpan/tahan keranjang, pesanan hari ini (detail, void, refund, ubah status), toggle habis, persetujuan PIN manager. Responsif 1440/1024/390 |
| Back-office | Halaman **Katalog** (menu, varian & pilihan, kategori), **Pesanan** (filter outlet/pembayaran/status/tanggal, detail, refund, void, ubah status), dialog **Pajak & service** di Outlet dengan contoh hitung langsung |
| Izin | Baru: `catalog.manage`, `catalog.availability`, `sales.read`, `sales.discount`, `sales.void`, `sales.refund`, `sales.settings`, dipasang ke template role yang ada (migrasi juga memperbarui role tenant lama) |
| Isolasi tenant | RLS + FORCE di 14 tabel baru, FK komposit `(tenant_id, id)`, tes lintas tenant |

## Migrasi
- `20261209000000_sales`: tabel katalog, pesanan, pembayaran, refund, webhook, outbox, counter nomor.
- `20261209000100_sales_rls`: RLS, CHECK uang (tidak negatif, refund ≤ dibayar), grant per role, izin baru untuk role sistem yang sudah ada.

## Hasil pengujian aktual (dijalankan 2026-12-09 di PostgreSQL 16 + Redis sungguhan)
- `packages/domain`: **12 lulus** (contoh desain 78.000 −10% = 70.200, kembalian 29.800; 2.000 cek alokasi acak).
- `packages/contracts`: **6 lulus**.
- `apps/api`: **64 lulus** di 6 file (14 tes baru Phase 2: total POS = server, mismatch/modifier salah/replay, PIN manager, penomoran, tunai idempoten bersamaan, split, QRIS webhook sah vs palsu, void, refund sebagian → penuh, status pesanan, isolasi tenant, foto menu).
- E2E Playwright: **2 lulus** — `phase1.spec.ts` (disesuaikan: setelah PIN kini terbuka workstation POS) dan `phase2.spec.ts` baru: owner membuat kategori + menu → cek Pajak & service → aktivasi perangkat → jual 2× Kopi Susu dine-in di POS (total Rp46.200 = 40.000 + service 2.000 + PBJT 4.200) → bayar uang pas → total sama di daftar Pesanan → refund Rp10.000 → *Refund sebagian*.
- `pnpm typecheck` dan `pnpm build` di root: lulus.
- `docs/openapi.json` diperbarui: 59 path (sebelumnya 38).
- Docker image Phase 2 **belum** saya build ulang di sini (lingkungan ini tidak bisa mengunduh npm dari dalam `docker build`). Dockerfile & compose sudah diperbarui (paket domain, volume `media`, env baru); perlu dicek saat build di mesin Anda/CI.

## Screenshot (`/mnt/project-files/tenant-os/phase2-screens/`, 2×)
POS: `p02-modifiers`, `p03-cart`, `p04-payment`, `p05-approval`, `p06-receipt`, `p07-orders`, `p08-order-detail`. Back-office: `b1-katalog`, `b2-katalog-produk`, `b3-katalog-varian`, `b4-pajak-service`, `b5-pesanan`, `b6-pesanan-detail`, `b7-refund`. Data demo "Kopi Senja" (bukan data nyata).

## Keputusan yang masih perlu dari bara
1. **Aturan pajak/service**: sekarang default PBJT 10% atas (subtotal + service), service 5% hanya dine-in, diskon item sebelum diskon order. Bisa diubah per outlet, tapi defaultnya perlu dikonfirmasi.
2. **Payment gateway**: adapter siap, provider belum dipilih. Sampai itu, POS hanya tunai (`PAYMENT_PROVIDER=none`). Refund non-tunai menunggu provider.
3. **Label status "Diproses"** untuk pesanan yang sedang dibuat dapur, apakah sudah pas.

## Belum dikerjakan / catatan
- Antrian offline: tombol Bayar dinonaktifkan saat offline; antrian transaksi offline (IndexedDB) masuk fase PWA/offline.
- Pesanan tahan (hold) masih tersimpan di perangkat masing-masing, belum di server.
- Struk dicetak lewat dialog cetak browser (80 mm). Printer thermal langsung (ESC/POS) belum.
- Warna brand tenant di database masih default lama `#DC2626` (terlihat di logo "KO" sidebar); butuh migrasi kecil jika ingin diganti ke rust.
- Data menu demo dibuat lewat skrip API dev, bukan lewat `seed.ts`.
- Input tanggal di filter Pesanan mengikuti format bahasa browser.

## Bug yang ditemukan & diperbaiki selama Phase 2
- Pembayaran tunai bersamaan dengan kunci idempotensi yang sama sempat menghasilkan 409; kini dicek ulang setelah mengunci pesanan, hasilnya 1 pembayaran.
- Pembuatan item pesanan bersarang gagal karena `tenantId` dobel; diperbaiki.
- Dialog PIN manager sempat menutup dialog bayar; kini lapisan terpisah.
- Template role kasir mendapat `catalog.availability`; tes eskalasi RBAC disesuaikan.
