# TENANT OS: laporan akhir build otomatis

Tanggal: 10 Desember 2026 · Repo `timeless280602-star/cashier` · PR #1 → #2 → #3 (draft) · **Belum di-deploy** (menunggu bara).

## Status singkat
Semua phase dari spesifikasi selesai dan teruji: fondasi, penjualan, dapur & meja, self-order QR, stok & HPP,
pembelian & keuangan, pelanggan & promo, analitik, lapangan (offline, printer, laci, notifikasi, tampilan, tutorial),
dan rilis (keamanan, backup, load test, panduan VPS). Aplikasi siap dipasang di VPS dengan `docs/deploy-vps.md`.

## Yang sudah dibangun

| Phase | Isi utama | Laporan |
|---|---|---|
| 1 Fondasi | Multi-tenant + RLS Postgres, auth (sesi cookie, MFA, PIN kasir), role & izin, outlet, perangkat (kode aktivasi), audit log, Docker Compose | `phase-1-report.md` |
| 2 Penjualan | Paket harga bersama (`packages/domain`), katalog + foto + varian, POS konsep A, pajak/service per outlet, pesanan, tunai + gateway per tenant (Midtrans/Xendit, kredensial terenkripsi), void & refund | `phase-2-report.md` |
| 3 Operasional | Layar dapur (KDS) real-time, stasiun, denah meja, bill per meja, reservasi | `phase-3-report.md` |
| 3b Self-order QR | Tamu pesan dari QR meja, bayar di kasir (kode/barcode), antrean belum bayar, kebijakan "masak setelah bayar" | `phase-3b-report.md` |
| 4 Stok & HPP | Ledger stok, resep, HPP per menu, opname, transfer, waste, batas stok ulang | `phase-4-report.md` |
| 5 Uang | Pemasok, PO, penerimaan sebagian, tagihan, biaya, jurnal otomatis berimbang, laba rugi, neraca, arus kas, tutup buku | `phase-5-report.md` |
| 6 Pelanggan | Member, tier, poin, promo otomatis, voucher, ulasan | `phase-6-report.md` |
| 7 Insight | Dashboard (cocok dengan jurnal), 13 dimensi analitik, menu engineering, jam ramai, prakiraan, ekspor CSV/XLSX/PDF | `phase-7-report.md` |
| 8 Lapangan | Offline + sinkron, PWA, printer thermal, laci kas, pusat notifikasi, tampilan per pengguna, logo & sampul, tutorial | `phase-8-report.md` |
| 9 Rilis | Tes keamanan, backup/restore teruji, load test, panduan VPS | `phase-8-report.md` |

Di luar aplikasi: website marketing (pratinjau artifact, hero video biji kopi, ID/EN), belum di-deploy dan formulir demo belum tersambung.

## Bukti tes (10 Des 2026, build terakhir)
- API 146/146 · domain 60/60 · contracts 6/6.
- E2E 12/12 di build produksi: daftar → kasir → dapur → QR → stok → keuangan → promo → dashboard → offline → printer & laci → notifikasi → PWA offline.
- Load test: 2.784 penjualan lunas dalam 60 detik oleh 12 kasir paralel, 0 error, 0 pesanan/pembayaran ganda.
- Latihan restore backup: data identik.

## Improvisasi penting (daftar lengkap per phase di `autopilot-log.md`)
- Gateway pembayaran per tenant, kredensial write-only terenkripsi; mode mock untuk tes.
- Sinkron offline "tandai, jangan tolak"; PIN offline aman tanpa menyimpan PIN asli.
- Laci kas opsional, tidak pernah menghalangi jualan; selisih langsung ke jurnal.
- Dashboard direkonsiliasi dengan jurnal; sorotan otomatis (HPP belum lengkap, stok, offline).
- Tampilan per orang dengan kontras dijaga otomatis; warna bisnis dari logo.
- Notifikasi dari pemindai berkunci unik (tidak pernah dobel), mengikuti izin, outlet, dan pilihan tiap orang.

## Butuh bara (dikumpulkan dari semua phase)

### A. Sebelum dipakai jualan (wajib)
1. Merge PR #1 → #2 → #3 ke `main` (urutan ini), lalu ikuti `docs/deploy-vps.md` langkah 0–7.
2. Siapkan domain/subdomain + HTTPS di reverse proxy yang sudah ada; pastikan WebSocket `/api/v1/rt` dan `X-Forwarded-For` diteruskan (contoh Nginx di panduan).
3. Pastikan `PUBLIC_URL` di `.env` (diisi otomatis dari domain) sudah benar sebelum mencetak QR meja.
4. Aktifkan backup otomatis (cron, langkah 7) dan simpan salinan di luar VPS.
5. Login super admin pertama, ganti password, aktifkan MFA.
6. Jalankan `loadtest.mjs` sekali di VPS (opsional tapi disarankan).

### B. Keputusan bisnis
- Login pelanggan di QR self-order: opsional (saran, sekarang begini) atau wajib.
- Food cost hijau/kuning (35%/45%) dan ambang sorotan: tetap umum atau bisa diatur per bisnis.
- Batas nilai PO yang butuh persetujuan (sekarang tidak ada batas).
- Siapa boleh posting opname, mengekspor data, tutup buku (default sudah masuk akal, lihat log).
- Default program poin/tier untuk pilot, kebijakan moderasi ulasan, pembulatan total rupiah.
- HPP perkiraan dengan resep sebagian: cukup, atau wajib 100% berbiaya.

### C. Bersama akuntan
- Review bagan akun bawaan (34 akun) dan perlakuan PBJT.
- Perlakuan akuntansi poin member (sekarang diskon saat ditukar).
- Saldo awal go-live: jurnal manual (modal, kas, bank, hutang lama) + stok awal lewat opname.

### D. Uji dengan perangkat & data nyata (UAT pilot)
- Printer thermal + laci kas sungguhan (USB Android/ChromeOS/Linux, Bluetooth BLE, Serial di Windows).
- Tablet dapur (KDS), HP tamu scan QR, pemindai barcode USB, kamera tablet.
- Cabut Wi-Fi saat ramai, lalu cek antrean tinjau offline di back-office.
- Data menu, resep, harga beli, dan satu bulan laporan keuangan asli pilot.
- Sandbox Midtrans/Xendit dengan kunci sandbox client + daftarkan URL webhook di dashboard provider.

### E. Butuh penyedia pihak ketiga (belum dibangun)
- Email (SMTP: Brevo/Mailgun/SES) untuk reset password sendiri dan laporan terjadwal. Sebelum ada: owner pakai password manager + MFA.
- WhatsApp/OTP untuk verifikasi member, notifikasi ke HP, promo ulang tahun.
- Refund QRIS lewat API provider (sekarang dicatat manual/tunai); potongan settlement gateway dicatat lewat pindah dana.
- Printer jaringan LAN (port 9100) butuh jembatan lokal; sekarang pakai dialog cetak browser.

### F. Belum dibangun (fitur lanjutan, tidak menghalangi go-live)
Jurnal pembayaran sebagian sebelum lunas, batal pembayaran pemasok, buka kembali periode tertutup, penyusutan,
rekonsiliasi mutasi bank, kalender libur/Ramadan di prakiraan, asisten AI (di-skip sesuai keputusan bara).

## Deploy pertama kali (ringkas; detail di `docs/deploy-vps.md`)
1. Docker + Compose plugin di VPS (swap bila RAM < 4 GB).
2. `git clone` ke `/opt/tenant-os` dengan deploy key read-only, `git checkout main`.
3. `bash infra/scripts/init-env.sh`: menanyakan domain, email super admin, dan port (default 3100, hanya 127.0.0.1, tidak bentrok dengan proyek lain), lalu membuat `.env` dengan rahasia acak. Simpan salinan `.env` di password manager.
4. `docker compose up -d --build --wait`.
5. Reverse proxy domain → `127.0.0.1:3100` (contoh Nginx/Caddy), HTTPS.
6. Login super admin (aktifkan MFA), owner mendaftarkan bisnis di `/register`, lalu ikuti urutan setup di langkah 6 panduan.
7. Cron `backup.sh` harian.
