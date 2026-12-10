# Laporan Phase 8 (Lapangan) & Phase 9 (Rilis)

Tanggal: 10 Desember 2026 · Branch `claude/project-thread-u6l5np` · PR #3 · Tidak ada deploy ke VPS.
Termasuk permintaan bara 10 Des: tampilan per pengguna, logo & gambar, tutorial interaktif, panduan VPS,
dan pilihan "Semua fitur lengkap" (pusat notifikasi + load test).

## Selesai

| Bagian | Isi |
|---|---|
| Kasir offline (8a) | Antrean penjualan tunai di IndexedDB, sinkron tepat sekali (kunci idempoten), PIN offline (PBKDF2, 14 hari), transaksi yang berubah saat offline ditandai untuk ditinjau, bukan ditolak. Halaman tinjau di Pesanan. |
| PWA | Service worker (produksi): kasir bisa dibuka ulang saat internet putus; manifest + ikon, bisa "Install app". API tidak pernah di-cache. |
| Printer thermal (8b) | Encoder ESC/POS sendiri (32/48 kolom), USB (WebUSB), Serial, Bluetooth BLE; struk, tiket dapur, laporan laci, tes cetak; jalur dialog cetak browser tetap ada. |
| Laci kas (8c) | Sesi opsional per perangkat (tidak menghalangi jualan), modal awal, kas masuk/keluar & buka laci tanpa jual (PIN manajer), hitung per pecahan, selisih wajib catatan + PIN manajer, otomatis ke jurnal. Riwayat di Keuangan → Kas & bank. |
| Tampilan per pengguna | Warna aksen bebas (color picker + slider R/G/B + hex + preset), ukuran tulisan Kecil/Sedang/Besar dengan slider, mode terang/gelap/sistem. Disimpan di akun, berlaku di back-office, kasir, dan dapur. Kontras teks dijaga otomatis (WCAG AA). |
| Logo & gambar | Upload logo (palet warna diambil dari logo, bisa jadi warna bisnis) dan foto sampul menu QR. Tampil di sidebar, kasir, struk, dan menu QR tamu. Foto menu sudah bisa diupload sejak Phase 2. |
| Tutorial | Tur interaktif back-office dan kasir: menyesuaikan role, bisa Lewati/Esc, bisa diulang dari menu akun / Pengaturan kasir. |
| Pusat notifikasi (8d) | Lonceng di header: 9 jenis (pesanan QR menunggu bayar, stok menipis, kedaluwarsa, PO menunggu persetujuan, tagihan jatuh tempo, refund, selisih laci & pembatalan beruntun, transaksi offline perlu ditinjau, ringkasan harian). Sesuai izin & outlet, tandai dibaca per orang, atur jenis per orang. |
| Keamanan (9) | Tes otomatis: 77 tabel tenant ber-RLS, role aplikasi tidak bisa membaca hash password/rahasia MFA/sesi, cek Origin, header keamanan, Permissions-Policy. |
| Backup (9) | `infra/scripts/backup.sh` (dump terverifikasi + gambar, rotasi 14 hari), `restore.sh`; latihan restore: jumlah pesanan, jurnal, tabel RLS & policy identik. |
| Load test (9) | `infra/scripts/loadtest.mjs`, hasil di bawah. |
| Panduan VPS | `docs/deploy-vps.md`: langkah 0–10 dari VPS kosong sampai backup otomatis, update, troubleshooting, cek keamanan. |

## Migrasi baru
`20261214000000_offline_sync`, `20261215000000_cash_drawer`, `20261216000000_personalization`,
`20261217000000_notifications`, `20261217000001_notification_scan_grants` (total 18 migrasi).

## Hasil tes (dijalankan 10 Des 2026)
- API: **146/146** lulus (18 file), termasuk `notifications.test.ts`, `personalization.test.ts`, `security.test.ts`, `drawer.test.ts`, `offline.test.ts`.
- Domain 60/60, contracts 6/6.
- E2E di build produksi (Next standalone): **12/12** lulus (1,3 menit), termasuk offline 3× putus, printer serial palsu + laci, notifikasi, tampilan, PWA offline.
- Load test lokal (4 vCPU, API 1 proses, Postgres + Redis di mesin yang sama), 12 kasir + 3 pembaca, 60 detik, 10% kirim ganda:

| Permintaan | Jumlah | p50 | p95 | Error |
|---|---|---|---|---|
| Buat pesanan | 2.784 | 132 ms | 343 ms | 0 |
| Bayar tunai | 2.784 | 86 ms | 149 ms | 0 |
| Kirim ulang pesanan/pembayaran | 245 / 245 | 40 / 56 ms | 66 / 99 ms | 0 |
| Daftar pesanan | 135 | 42 ms | 72 ms | 0 |
| Notifikasi | 135 | 36 ms | 62 ms | 0 |
| Dashboard | 135 | 566 ms | 2,2 dtk | 0 |

  2.784 penjualan lunas dalam 61 detik (45,6/detik), di server tepat 2.784 pesanan dan 2.784 lunas, 0 duplikat.
  Dashboard melambat karena data bertambah terus-menerus selama tes; kafe nyata jauh lebih sepi.

## Screenshot
`/mnt/project-files/tenant-os/phase8-screens/` (e8-01 … e8-10, p-01 … p-04).

## Bug ditemukan & diperbaiki
Lihat `docs/autopilot-log.md` bagian Phase 8 dan 9 (antara lain: dekorator MFA yang berpindah, form logo yang mereset
warna, image Docker tanpa `public/`, tombol Esc dialog kasir, izin baca pemindai notifikasi).

## Ditunda
Tidak ada dari daftar Phase 8–9. Di luar cakupan: reset password lewat email (butuh SMTP), printer LAN (port 9100),
notifikasi WhatsApp/email (butuh penyedia).
