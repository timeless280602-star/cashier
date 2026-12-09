# Laporan Phase 3 — Operasional (KDS, meja, reservasi, pisah/gabung tagihan)

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS.

## Selesai

| Area | Isi |
|---|---|
| Stasiun & routing | Stasiun per outlet (Dapur, Bar, Pastry, Lainnya), satu stasiun default. Kategori menu diarahkan ke stasiun; kategori tanpa arah masuk stasiun default. Setiap item pesanan mendapat stasiunnya saat dikirim ke dapur |
| KDS (layar dapur/bar) | Perangkat KDS menampilkan antrean stasiunnya (atau semua stasiun). Tiket besar terbaca dari jauh: nomor, meja/tipe, timer, item + varian + catatan. Ketuk item: Antre → Dibuat → Siap (ketuk lagi untuk mengembalikan). "Mulai semua", "Siap semua", daftar "Baru selesai" untuk membatalkan salah tekan. Warna umur tiket: normal, kuning ≥ 8 menit, rust ≥ 15 menit. Bunyi tiket baru (opsional). Layar bisa dikunci ke satu stasiun dari back-office |
| Status pesanan | Pesanan **Siap** hanya bila semua item yang relevan siap (diturunkan dari status item oleh `packages/domain`) |
| Real-time | Socket.IO di `/api/v1/rt` lewat proxy web yang sama, autentikasi cookie sesi, room per outlet, adaptor Redis. Event hanya berisi "ada perubahan" + id; data diambil ulang lewat endpoint biasa yang dicek izinnya. Bila koneksi putus, layar otomatis polling dan menyegarkan semuanya saat tersambung lagi |
| Meja (POS) | Tab **Meja** di POS: denah per area (sama dengan editor), status meja (kosong, terisi + tamu/waktu/sisa tagihan, pesanan siap, reservasi). Buka meja dengan jumlah tamu, tambah pesanan per ronde ("Kirim ke dapur"), bayar per ronde atau "Bayar semua", pindah meja, gabung meja, tutup meja (hanya bila lunas) |
| Pisah & gabung tagihan | Pisah item/jumlah ke tagihan baru (pajak & service dihitung ulang dengan tarif pesanan asal); gabung semua ronde belum bayar jadi satu tagihan. Ditolak bila sudah ada pembayaran, ada pembayaran tertunda, atau diskon yang tidak bisa dibagi adil |
| Reservasi | Back-office **Reservasi**: per outlet per hari, buat/ubah, pilih meja (yang muat), batal, tidak datang, pulihkan, dudukkan (membuka meja di POS). Meja tidak bisa dipesan dua kali di jam yang bertabrakan (constraint database) |
| Back-office | Halaman baru **Denah meja** (editor seret-lepas + tombol panah, bentuk/ukuran meja, area), **Dapur & stasiun** (routing kategori, ringkasan arah pesanan), pemilih stasiun untuk layar KDS di **Perangkat** |
| Izin | Baru: `floor.manage` (owner, manager outlet), `reservations.manage` (owner, manager, kasir, waiter), `payments.settings` (owner). Perangkat KDS/POS hanya bisa bump di outletnya; layar yang terikat stasiun tidak bisa bump item stasiun lain |
| Isolasi tenant | RLS + FORCE di 6 tabel baru, FK komposit, outlet bisnis lain dijawab 404, room real-time memakai id tenant |

## Kriteria penerimaan Phase 3

| Kriteria | Bukti |
|---|---|
| Minuman hanya di Bar, makanan di Dapur, < 2 detik | Tes API: event real-time tiba < 2 s dan layar Bar hanya berisi minuman. E2E browser: tiket tampil di layar Bar **129 ms** setelah tombol "Kirim ke dapur" ditekan, berisi Kopi Susu tanpa Nasi Goreng |
| Pesanan Ready bila semua item relevan siap | Tes API "an order is Ready only when every relevant item is ready" + tes domain `deriveFulfillment` |
| Dua perangkat membuka meja yang sama: satu berhasil, satu konflik | Tes API paralel: hasil `[201, 409]`, kode `TABLE_OCCUPIED` (indeks unik parsial `table_sessions_one_open`) |

## Migrasi
- `20261209010000_operations`: stasiun, routing kategori, area, meja, sesi meja, reservasi, status dapur per item, `btree_gist` + exclusion constraint reservasi, indeks unik parsial, RLS, grant.
- `20261209010100_operations_permissions`: izin baru ke role sistem tenant yang sudah ada.

## Hasil pengujian aktual (2026-12-09, PostgreSQL 16 + Redis sungguhan)
- `packages/domain`: **16 lulus** (4 baru: status turunan, langkah item, umur tiket, routing).
- `packages/contracts`: **6 lulus**.
- `apps/api`: **80 lulus** di 8 file. 10 tes baru Phase 3: koneksi real-time hanya dari origin aplikasi + sesi, routing + event < 2 s, Ready turunan + stasiun lain ditolak + recall, tiket > 12 jam tidak tampil, outlet "setelah lunas", buka meja bersamaan, ronde + pisah + gabung + tutup dengan total tepat, pindah & gabung meja, reservasi bertabrakan + dudukkan, isolasi tenant.
- E2E Playwright (Chromium): **3 lulus** (Phase 1, 2, dan 3 baru).

## Screenshot
`/mnt/project-files/tenant-os/phase3-screens/`: k01–k04 (KDS Bar & semua stasiun, ronde baru, setelah bump), f01–f08 (denah di POS, inspector meja, ronde, pisah tagihan, bayar semua, lunas, meja reservasi), b01–b05 (editor denah, stasiun, reservasi, perangkat, form reservasi).

## Bug ditemukan & diperbaiki saat pengujian
- CI merah di Phase 2+: `next/font/google` gagal membaca respons Google Fonts. Font Manrope dan IBM Plex Sans sekarang di-host sendiri (lisensi OFL), build tidak butuh internet ke Google.
- Socket real-time tidak tersambung lewat proxy web: Next.js mengalihkan `/rt/` ke `/rt`, dan handshake long-polling tidak membawa header Origin. Path socket kini tanpa garis miring, dan handshake tanpa Origin hanya diterima bila browser menandainya `Sec-Fetch-Site: same-origin` (dites, termasuk penolakan origin asing).
- Toast di POS menutupi tombol "Kirim ke dapur"/"Bayar" selama 4 detik (ketahuan dari e2e). Di POS/KDS toast pindah ke atas tengah.
- Owner dengan akses "semua outlet" yang meminta outlet bisnis lain mendapat 200 kosong; kini 404.
- Stasiun yang diarsipkan tetap tercatat sebagai default; kini dilepas.
- Generator OpenAPI tidak pernah selesai karena koneksi Redis adaptor real-time; koneksinya kini ditutup saat shutdown.
- Grid tiket KDS memotong tiket panjang; baris grid kini mengikuti isi.

## Improvisasi (dicatat juga di autopilot-log)
- Tiket yang terlupa > 12 jam tidak lagi tampil di KDS, supaya pesanan kemarin yang tidak ditandai selesai tidak memenuhi layar.
- Toggle "habis" di satu kasir langsung menyegarkan menu kasir lain di outlet yang sama (event `catalog`).
- "Bayar semua" di meja menggabungkan ronde yang belum dibayar menjadi satu tagihan lalu membuka pembayaran; bila tidak bisa digabung, kasir diarahkan bayar per ronde.
- Daftar "Baru selesai" + tombol Kembalikan di KDS, dan toast "Batalkan" setelah "Siap semua".

## Belum / batasan
- Tiket dapur cetak per stasiun (printer termal) ada di Phase 8; saat ini cetak tiket lewat browser dari POS (Phase 2).
- Denah: belum ada rotasi meja dan dekorasi (dinding, bar); cukup untuk operasional.
- Satu replika API disarankan sampai WebSocket dipastikan lewat reverse proxy VPS (lihat `docs/deployment.md`).
