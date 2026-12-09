# Laporan Phase 7 — Insight: dashboard, analitik, prakiraan, ekspor (tanpa AI)

Tanggal: 2026-12-09/10 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS. Asisten AI tetap dilewati sesuai keputusan bara: semua sorotan dan prakiraan memakai aturan yang tertulis.

Inti phase ini: **Ringkasan menjadi dashboard bisnis** dan **angka penjualan bersihnya dicocokkan otomatis dengan jurnal** Phase 5 (kotak hijau "Cocok dengan jurnal", atau "n transaksi sedang dijurnal", atau "Selisih Rp…"). Workspace **Analitik** baru berisi 7 tab. Setiap laporan bisa **diekspor ke Excel, CSV, atau PDF** sesuai filter di layar, dan setiap ekspor tercatat di audit log.

Kriteria penerimaan Phase 0:
- **"Angka dashboard sama dengan query rekonsiliasi pada data seed"**: dibuktikan tiga kali.
  - Tes API membandingkan dengan query SQL terpisah, total kasir, dan jurnal.
  - Tes e2e di browser.
  - Data demo 56 hari. Untuk 30 hari, penjualan bersih Rp125.768.553 dan jurnal Rp125.768.553.
- **"Ekspor CSV/Excel/PDF sesuai filter"**: dibuktikan lewat tes API (isi file + keterangan filter di metadata) dan e2e (CSV yang diunduh hanya berisi kategori yang difilter).

## Selesai

| Area | Isi |
|---|---|
| Definisi angka (`packages/domain`, sama di server, layar, ekspor) | **Pesanan** = lunas / refund sebagian / refund penuh, dihitung pada tanggal bisnis. **Penjualan** = setelah diskon & promo, sebelum pajak & service. **Refund** dihitung pada tanggalnya sendiri, hanya bagian net. **Penjualan bersih** = penjualan − refund. Tanpa filter selain periode & outlet, penjualan bersih harus sama dengan jurnal (penjualan + diskon + retur). Laba kotor, laba usaha, dan food cost (HPP ÷ penjualan bersih) diambil dari jurnal. Juga: rata-rata per pesanan, porsi, refund rate, retensi, perputaran persediaan, waste %, dan stok cukup untuk n hari |
| Ringkasan (dashboard) | Periode: Hari ini, 7 hari (default), 30 hari, Bulan ini. Pilih outlet, tombol Ekspor. **Hero penjualan bersih**: perubahan vs periode sebelumnya, penjualan kotor, pajak, service, grafik harian (per minggu untuk periode panjang). **Kotak rekonsiliasi jurnal**: memeriksa ulang tiap 5 detik selama masih ada transaksi yang dijurnal. **Sorotan** (lihat baris berikut). 6 KPI dengan pembanding: pesanan, rata-rata, laba kotor + margin, laba usaha, food cost (selisih dalam poin), refund. Juga: peta jam sibuk, menu terlaris, menu kurang laku, metode bayar, kanal pesanan, panel stok. Banner penyiapan tetap di atas sampai selesai. Role tanpa izin analitik (mis. kasir) tetap melihat halaman penyiapan lama |
| Sorotan berbasis aturan | Maksimal 6, masing-masing menaut ke halaman terkait: penjualan bersih naik/turun ≥ 5%; hari & jam tersibuk menurut jumlah pesanan (nama hari baru disebut setelah ada pesanan di ≥ 3 hari berbeda); food cost naik/turun ≥ 1 poin, beserta bahan yang harga belinya naik; **HPP belum lengkap** (menu terjual tanpa resep, jadi margin terlihat lebih baik); refund ≥ 3%; menu terlaris; menu aktif yang tidak terjual; bahan di bawah batas / batch hampir kedaluwarsa |
| Analitik › Penjualan | Rincian per hari, minggu, bulan, menu, kategori, outlet, kasir, metode bayar, kanal, jenis pesanan, pelanggan (member/bukan/tier), jam, atau hari dalam minggu. Grafik menyesuaikan: batang waktu untuk dimensi waktu, peringkat untuk dimensi lain. Tabel lengkapnya sama persis dengan isi ekspor, dengan total. Per menu/kategori ditambah HPP, laba kotor, dan bagian |
| Filter bersama | Satu periode dan satu set filter untuk semua tab: 6 preset + tanggal bebas, outlet, kanal, jenis pesanan, metode bayar, pelanggan, kasir, kategori menu. Filter aktif tampil sebagai chip yang bisa dihapus satu per satu. Laba dan cocok-jurnal hanya untuk filter periode + outlet, dan layar menjelaskannya |
| Analitik › Menu | **Matriks menu engineering**: Andalan / Laris margin tipis / Untung kurang laku / Perlu ditinjau. Batasnya 70% dari porsi rata-rata dan margin rata-rata tertimbang. Tiap kelas punya saran tindakan. Tabel profitabilitas per menu: porsi, penjualan, HPP, laba, margin, cakupan HPP. Menu tanpa resep tidak diberi kelas dan tidak menggeser batas |
| Analitik › Jam sibuk | Peta hari × jam (pesanan atau penjualan), grafik per jam dan per hari dalam minggu |
| Analitik › Outlet | Kartu per outlet: penjualan bersih, bagian dari total, perubahan, pesanan, rata-rata, laba kotor, food cost, refund, jam tersibuk, rating menu. Ditambah grafik perbandingan. Tab hanya muncul bila ada lebih dari 1 outlet |
| Analitik › Promo | Total potongan promo & poin. Pesanan dengan vs tanpa promo (rata-rata sebelum diskon dan dibayar), dengan catatan bahwa ini korelasi, bukan bukti. Potongan per promo dan hadiah poin: pesanan, voucher, penjualan, rata-rata, potongan / nilai kotor |
| Analitik › Pelanggan | Member aktif (baru/kembali), retensi (member periode lalu yang datang lagi), belanja berulang, porsi penjualan member, rata-rata member vs tamu biasa, sebaran frekuensi kunjungan, 10 member dengan belanja terbesar (nama dan nomor tersamar bagi yang tidak punya izin lihat pelanggan) |
| Analitik › Prakiraan | 7/14/28 hari ke depan: rata-rata hari yang sama dalam 4 minggu terakhir × tren (28 hari terakhir vs 28 hari sebelumnya, dibatasi ±20%). Rentang rendah–tinggi ditampilkan. Ketepatan diuji ke 14 hari terakhir. Hari ini berjalan ditampilkan. **Asumsi ditulis di layar dan di ekspor**, termasuk bahwa libur, Ramadan, cuaca, acara, dan promo tidak diperhitungkan |
| Ekspor | Excel (.xlsx dengan format angka Rupiah/persen, kolom beku, judul + keterangan filter), CSV (UTF-8 BOM, CRLF, aman dari formula injection), PDF (A4, Manrope + IBM Plex Sans, keterangan filter di halaman dan metadata). Dibuat server dari filter yang sama dengan layar. Tersedia di Ringkasan, 7 tab Analitik, dan Keuangan (laba rugi, neraca, arus kas). Setiap ekspor dicatat `report.exported` di audit log beserta filternya |
| Izin | `insight.read` (lihat analitik) dan `data.export` (ekspor). Owner, manajer outlet, staf keuangan, dan auditor mendapat keduanya. Manajer hanya melihat outletnya sendiri (403 untuk outlet lain, juga di ekspor). Kasir tidak punya akses. Ekspor laporan keuangan butuh `finance.read` + `data.export` |

## Migrasi
- `20261213000000_insight_permissions`: izin `insight.read` + `data.export` untuk role bawaan bisnis yang sudah ada. Juga indeks `orders_insight_idx` (bisnis, tanggal bisnis, outlet; hanya pesanan lunas) dan `refunds_tenant_created_idx`.
- Paket baru di API: `pdfkit` 0.21 (PDF) dan `fflate` 0.8 (zip untuk .xlsx yang ditulis sendiri, tanpa pustaka spreadsheet). Font Manrope & IBM Plex Sans (OFL) ada di `apps/api/assets/fonts`, jadi PDF tidak mengambil font dari internet.

## Hasil pengujian aktual (2026-12-10, PostgreSQL 16 + Redis sungguhan)
- `apps/api`: **131 lulus** di 13 file, termasuk 11 tes baru di `insight.test.ts`. Datanya dua outlet, latte dengan resep 18 g × Rp250, croissant tanpa resep, promo kopi 10%, 6 penjualan (satu digeser 7 hari ke belakang, satu direfund Rp10.000). Yang diuji:
  - KPI ringkasan = query rekonsiliasi SQL terpisah = total kasir = jurnal. HPP Rp18.000 dari jurnal. Croissant dilaporkan sebagai "HPP belum lengkap".
  - Periode 7 hari memindahkan pesanan lama ke periode pembanding, dan keduanya tetap cocok.
  - Jumlah setiap dimensi rincian = total.
  - Filter outlet. Filter selain periode/outlet mematikan laba & cocok-jurnal. Parameter salah → 400.
  - Manajer hanya melihat outletnya (403 untuk yang lain, juga di ekspor). Kasir 403.
  - Kelas menu engineering. Prakiraan (hari pertama = pola minggu lalu, asumsi menyebut libur nasional, horizon 90 → 400).
  - **CSV, Excel, dan PDF mengikuti filter**: header dan baris CSV, `core.xml` xlsx berisi outlet yang dipilih, Title/Subject PDF. Laporan keuangan juga diuji. Audit mencatat ≥ 6 ekspor.
  - Role khusus yang hanya punya `insight.read` ditolak saat ekspor.
  - CSV menetralkan sel yang diawali `=`, `+`, `-`, `@`.
- `packages/domain`: **53 lulus**, termasuk 6 tes baru: persentase, menu engineering, dan prakiraan (pola datar tepat, tren dibatasi ±20%, data kurang dijelaskan). `packages/contracts`: **6 lulus**. Typecheck API dan web bersih. `next build` lulus.
- E2E Playwright (Chromium): **8 lulus** (Phase 1–6 + Phase 7 baru). Phase 1 disesuaikan karena Ringkasan kini dashboard: tes memeriksa banner penyiapan, bukan lagi teks "Masuk sebagai".
  - Alur Phase 7: owner baru → kasir menjual 2 Kopi Susu (Rp44.000) dan 1 Croissant (Rp27.500).
  - **Ringkasan**: penjualan bersih Rp65.000, pajak Rp6.500, rata-rata Rp32.500, lalu **"Cocok dengan jurnal"** (pesanan Rp65.000 · jurnal Rp65.000).
  - **Analitik › Menu**: Kopi Susu Rp40.000, Croissant Rp25.000, total Rp65.000. Filter kategori Kopi menyisakan Kopi Susu 100%.
  - **Ekspor CSV**: file yang diunduh berisi Kopi Susu 40000 dan tidak berisi Croissant.
  - Tab Jam sibuk dan Prakiraan terbuka.

## Screenshot
`/mnt/project-files/tenant-os/phase7-screens/` (data demo Kopi Senja, 2×):
- 01 Ringkasan 7 hari, 02 Ringkasan 30 hari.
- 03 Analitik per hari, 04 per menu, 05 dengan filter QRIS.
- 06 Matriks menu, 07 Jam sibuk, 08 Outlet, 09 Promo, 10 Pelanggan, 11 Prakiraan.
- 12 menu Ekspor di Keuangan, ditambah contoh PDF laba rugi yang diunduh.

Data demo Kopi Senja (skrip di `/mnt/project-files/tenant-os/scripts/`):
- `phase7-demo.mjs`: 56 hari pesanan lewat API asli (kasir, promo, member, QRIS lewat gateway mock sementara, refund), dua kasir baru, penerimaan barang mingguan. Tanggal digeser ke belakang di DB dev.
- `phase7-expenses.mjs`: 13 biaya Oktober–November.
- `phase7-spread-dec9.sql`: menyebar jam pesanan demo 9 Des.
- `phase7-members.sql`: menyebar riwayat member ke 182 member, supaya tab Pelanggan realistis.
- `phase7-shots.cjs`: screenshot.

Hasil 30 hari:
- Penjualan bersih Rp125,8 jt (+22,4%), 1.877 pesanan, rata-rata Rp67.189.
- Laba kotor Rp87,8 jt (margin 67,9%), laba usaha Rp41,6 jt, food cost 33%.
- Refund 0,3%, perputaran persediaan 2,86×, waste 0,6%.
- 164 member aktif, retensi 89,5%.

## Bug ditemukan & diperbaiki saat pengujian
- API berjalan dari `dist` lama sehingga HPP menu kosong. Setelah build ulang, cocok. (Catatan dev: setiap ubahan API perlu `npm run build` sebelum dev server dijalankan ulang. Vitest membaca source, jadi tes bisa lulus walau dist lama.)
- Generator demo berhenti di `PRODUCT_SOLD_OUT` karena menu habis ikut terpilih. Sekarang hanya menu yang tersedia yang dipakai, dan DB dipulihkan dari dump sebelum diulang.
- **Ditemukan oleh e2e:**
  - Daftar filter (kategori, kasir, tier) disimpan 60 detik, jadi kategori yang baru dibuat belum bisa dipilih. Sekarang daftar dimuat ulang setiap Analitik dibuka.
  - Dashboard tidak memperbarui "sedang dijurnal". Sekarang memeriksa ulang tiap 5 detik sampai jurnal menyusul.
- **Cek visual:**
  - Kolom peta jam menyempit di mode ringkas.
  - Label matriks menu bertumpuk / terpotong (sekarang ditempatkan bergantian kanan/kiri/atas/bawah).
  - Label sumbu "175 pesanan" terlipat.
  - Batang peringkat tidak sama panjang karena teks keterangan berbeda lebar, jadi panjang batang tidak bisa dibandingkan. Sekarang satu grid untuk semua baris.
  - Tombol Ekspor turun sendirian ke baris kedua. Sekarang di kepala halaman Analitik.
  - Kartu outlet menyisakan kolom kosong.
  - Jumlah pesanan tanpa titik ribuan di sorotan.
- **Sorotan menyesatkan pada bisnis baru:**
  - "Kamis adalah hari tersibuk" muncul padahal baru ada data 1 hari. Sekarang nama hari baru disebut setelah ada pesanan di ≥ 3 hari berbeda.
  - Food cost 0% / margin 100% saat menu belum punya resep. Sekarang ada sorotan "HPP belum lengkap" dan catatan "Tanpa HPP n menu" di KPI.
- Hari tersibuk di sorotan dihitung dari penjualan, sedangkan peta jam memakai jumlah pesanan. Keduanya sekarang memakai jumlah pesanan.

## Improvisasi (dicatat juga di autopilot-log)
- **Cocok-jurnal sebagai fitur**, bukan hanya tes: dashboard menampilkan status rekonsiliasi setiap saat, termasuk "sedang dijurnal" saat antrean jurnal belum habis. Selisih tampil merah.
- **HPP diperkirakan untuk porsi yang belum berbiaya.** Bila hanya sebagian porsi menu punya biaya (mis. resep baru dibuat di tengah periode), sisanya dihitung dengan biaya per porsi yang sama, dan cakupan HPP ditampilkan. Menu tanpa biaya sama sekali tetap "—" dan dilaporkan sebagai "HPP belum lengkap".
- Sorotan berbasis aturan pengganti asisten AI, masing-masing dengan tautan tindakan.
- Promo: perbandingan pesanan dengan vs tanpa promo, dengan catatan korelasi bukan sebab-akibat.
- Prakiraan menulis asumsinya dan menguji ketepatannya ke 14 hari terakhir, supaya owner tahu seberapa jauh angka itu bisa dipercaya.
- Ekspor Excel ditulis sendiri (SpreadsheetML + fflate) untuk menghindari pustaka spreadsheet besar dengan riwayat celah keamanan. CSV dilindungi dari formula injection.
- Ekspor juga ditambahkan ke laporan Keuangan Phase 5 (laba rugi, neraca, arus kas).
- **Data demo:** riwayat 56 hari dibuat lewat API asli lalu tanggalnya digeser ke belakang di DB dev, gateway mock dipakai sementara (placeholder Midtrans dikembalikan), jam pesanan 9 Des disebar, dan riwayat member disebar ke 160 member baru beserta poin, kunjungan, belanja, dan tier yang dihitung ulang.

## Belum / keputusan terbuka
- Prakiraan belum mengenal kalender libur nasional, Ramadan, atau acara. Ini tertulis di layar.
- Laporan terjadwal lewat email/WhatsApp belum ada (butuh penyedia pengiriman).
- Asisten AI dilewati sesuai keputusan bara.
- Date picker di screenshot tampil `mm/dd/yyyy` karena Chromium headless. Browser berbahasa Indonesia menampilkan `dd/mm/yyyy`.

### Butuh bara / client nanti
- Izin bawaan: siapa yang boleh mengekspor. Sekarang owner, manajer outlet, staf keuangan, dan auditor punya `data.export`. Owner bisa mencabutnya per role.
- Ambang sorotan: penjualan ±5%, food cost ±1 poin, refund ≥ 3%. Juga apakah food cost perlu target per bisnis.
- Apakah HPP yang diperkirakan (cakupan sebagian) cukup, atau menu harus 100% berbiaya sebelum dilaporkan.
- Riwayat demo bersifat sintetis (dibuat lewat API, tanggal digeser di dev). Perlu uji dengan data pilot asli.
