# Laporan Phase 5 — Uang: pembelian & keuangan

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS.

Inti phase ini: **PO tidak mengubah stok**, penerimaan (termasuk sebagian) menambah stok sebanyak yang datang dan menjadi tagihan bila tempo, dan **setiap transaksi masuk jurnal yang seimbang secara otomatis**. Laporan laba rugi, neraca dan arus kas adalah jumlah dari jurnal itu. Jurnal yang sudah diposting tidak bisa diubah atau dihapus, hanya dibalik.

## Selesai

| Area | Isi |
|---|---|
| Pemasok | Kontak, tempo bayar (hari), NPWP, rekening, catatan. Katalog per pemasok: satuan beli (pak/kotak/slop), kode di pemasok, harga terakhir yang diperbarui otomatis dari setiap penerimaan, riwayat harga per penerimaan dan tanda naik/turun. Hutang, hutang telat, belanja 90 hari, kiriman terakhir. Arsip |
| Pesanan pembelian (PO) | Draf → diajukan → disetujui → diterima sebagian → diterima lengkap, atau ditutup (sisa tidak datang) / dibatalkan. Baris terisi dari katalog pemasok (satuan + harga terakhir) dan bisa diisi dari **saran restock** Phase 4. Pengguna dengan izin setujui langsung tersetujui saat menyimpan. PO **tidak** menyentuh stok maupun jurnal |
| Penerimaan dari PO | Isi jumlah yang benar-benar datang per baris (bisa sebagian, tidak bisa melebihi sisa: `OVER_RECEIPT`), harga faktur, lot + kedaluwarsa. Bayar tempo (jadi tagihan, jatuh tempo default = tempo pemasok), tunai, atau transfer bank. Peringatan bila harga naik ≥ 5% dari harga terakhir: "HPP rata-rata ikut naik. Cek harga jual di Resep & HPP." |
| Penerimaan tanpa PO | Dialog Terima barang di Stok kini memilih pemasok terdaftar (atau nama toko bebas), cara bayar dan akun kas/bank, atau tempo dengan jatuh tempo |
| Tagihan & hutang | Tagihan otomatis dari penerimaan tempo dan biaya tempo. Pita **umur hutang** (belum jatuh tempo, telat 1–30, 31–60, 61–90, > 90 hari) + per pemasok. Daftar dengan sisa, jatuh tempo / telat n hari. Panel: total, dibayar, dipotong retur, sisa, asal (tautan ke PO), riwayat pembayaran dengan nomor jurnal. Bayar sebagian atau lunas dari akun kas/bank (tidak boleh melebihi sisa) |
| Retur pembelian | Barang keluar dari stok pada HPP rata-rata; pemasok memotong tagihan (default tagihan terbuka paling lama) atau mengembalikan uang ke kas/bank. Selisih nilai kredit vs HPP dicatat sebagai selisih harga beli. Tidak bisa meretur melebihi stok |
| Bagan akun | 34 akun bawaan per bisnis (kas outlet, kas kecil, bank, saldo payment gateway, persediaan, persediaan dalam perjalanan, hutang usaha, hutang pajak PBJT, modal, penjualan, service, diskon, refund, HPP, selisih harga beli, waste, selisih opname, beban sewa/listrik/gaji/…). Bisa menambah akun sendiri; akun sistem bisa diganti nama tapi tidak diarsipkan |
| Jurnal otomatis | Penjualan lunas, refund, setiap pergerakan stok (penerimaan, penjualan → HPP, waste, transfer, opname, retur), waste pesanan, pembayaran pemasok, biaya, pindah dana. Dikerjakan dari antrean yang diisi trigger database di transaksi yang sama dengan kejadiannya, jadi **tepat sekali** walau server restart atau dijalankan paralel |
| Jurnal manual & pembalik | Jurnal manual multi-baris dengan indikator seimbang (tombol posting mati bila selisih). Persediaan, persediaan dalam perjalanan dan hutang usaha hanya boleh berubah lewat stok/tagihan. Jurnal manual dan pindah dana bisa dibalik sekali; jurnal otomatis dikoreksi lewat transaksinya (refund, opname, batal biaya) |
| Laba rugi | Format laporan cetak dengan kolom periode lalu + Δ (biaya naik = merah), klik akun membuka buku besarnya. Laba bersih, penjualan bersih, food cost, margin kotor dan bersih, grafik laba bersih per hari dengan tooltip (pendapatan, HPP, beban). Filter periode (hari ini, 7 hari, bulan ini, bulan lalu, tahun ini, tanggal bebas) dan outlet. Tombol Cetak |
| Neraca | Aset vs kewajiban + ekuitas (termasuk laba berjalan), tanda **Seimbang**, dan **cek silang**: persediaan = nilai buku stok, persediaan dalam perjalanan = transfer belum diterima, hutang usaha = sisa tagihan pemasok. Neraca saldo (debit/kredit semua akun) bisa dibuka |
| Arus kas | Metode langsung: saldo awal, penerimaan penjualan, refund, bayar pemasok, biaya, pajak, investasi, pendanaan, saldo akhir, tanda cocok dengan saldo kas & bank. Per akun kas/bank (awal, masuk, keluar, akhir) dan grafik kas bersih per hari (masuk/keluar lebih besar) |
| Jurnal & buku besar | Daftar jurnal per periode, filter sumber, cari keterangan; panel baris debit/kredit, asal (tautan ke pesanan, PO, tagihan, retur, transfer, opname, biaya), pembalik. Bagan akun + buku besar per akun dengan saldo awal, mutasi dan saldo berjalan |
| Biaya | Form catat biaya selalu terbuka (akun biaya/HPP/aset, keterangan, jumlah, tanggal, dibebankan ke outlet atau pusat, tunai/bank/tempo ke pemasok). Komposisi biaya periode dalam satu pita. Batal biaya = jurnal pembalik (biaya tempo hanya selama tagihannya belum dibayar) |
| Kas & bank | Saldo tiap akun kas/bank hari ini, pindah dana (setor kas ke bank, pencairan gateway) dengan potongan/biaya yang otomatis jadi beban payment gateway & bank, riwayat pindah dana |
| Tutup buku | Owner menutup periode sampai tanggal yang sudah lewat. Setelahnya tidak ada jurnal bertanggal di periode itu: jurnal manual ditolak, transaksi otomatis yang terlambat (mis. refund) dicatat di hari buka berikutnya dengan tanggal asli disimpan. Hanya maju, dan ditolak bila masih ada transaksi yang belum dijurnal |
| Izin | 7 izin baru: lihat/kelola/setujui pembelian, lihat laporan keuangan, catat biaya, kelola keuangan (bayar tagihan, jurnal manual, akun, pindah dana), tutup buku. Role bawaan: owner (semua), manajer outlet (pembelian + setujui + biaya), staf gudang (lihat & kelola pembelian), keuangan (lihat pembelian, lihat/catat/kelola keuangan), auditor (lihat) |

## Migrasi
- `20261211000000_finance`: 15 tabel baru (penomoran dokumen, pemasok + katalog, PO + baris, tagihan, pembayaran, retur + baris, akun, jurnal + baris, biaya, pengaturan keuangan, antrean jurnal), kolom pemasok/PO/cara bayar di penerimaan barang, FK komposit per tenant, CHECK (debit atau kredit, tidak keduanya; jumlah positif; cara bayar konsisten), trigger: jurnal harus seimbang (deferred), jurnal tidak bisa diubah/dihapus siapa pun, periode tertutup, pembalik hanya sekali; trigger pengisi antrean jurnal; seed bagan akun untuk bisnis baru + backfill bisnis lama + backfill antrean untuk transaksi lama; RLS FORCE; grant (jurnal, pembayaran dan retur hanya SELECT/INSERT); izin baru ke role bawaan.

## Hasil pengujian aktual (2026-12-09, PostgreSQL 16 + Redis sungguhan)
- `apps/api`: **106 lulus** di 11 file (10 tes baru di `finance.test.ts`):
  - PO tidak mengubah stok; penerimaan sebagian menambah stok sejumlah yang diterima; penerimaan berlebih ditolak; peringatan harga +10%; rata-rata bergerak; tagihan tempo terbentuk;
  - tutup sisa PO vs batal; izin: staf gudang mengajukan, manajer menyetujui, kasir ditolak (403);
  - **laba rugi = penjualan − HPP − biaya** dihitung ulang secara independen; neraca seimbang + 3 cek silang cocok; arus kas cocok; jumlah jurnal per sumber;
  - database menolak jurnal tidak seimbang; role aplikasi tidak bisa UPDATE/DELETE jurnal; **owner pun ditolak** (`JOURNAL_IMMUTABLE`); jurnal hanya bisa dibalik sekali;
  - periode tertutup: jurnal manual ditolak, transaksi otomatis bergeser ke hari buka;
  - **drain antrean paralel → setiap transaksi dijurnal tepat sekali**;
  - retur memotong tagihan dengan selisih harga −Rp10.000; bayar melebihi sisa ditolak;
  - biaya tempo dibatalkan + pencairan gateway dengan potongan; isolasi antar bisnis.
- `packages/domain`: **30 lulus** (4 baru: saldo normal akun, pembagian refund ke penjualan/service/pajak, umur hutang, perubahan harga). `packages/contracts`: **6 lulus**. Typecheck API dan web bersih, `next build` lulus.
- E2E Playwright (Chromium): **6 lulus** (Phase 1, 2, 3, 3b, 4, dan 5 baru, 43,5 detik). Phase 5: owner baru menambah pemasok "CV Susu Uji" (tempo 14 hari) + katalog susu Rp20.000/kotak → PO-0001 10 kotak (satuan & harga terisi dari katalog, Rp200.000, langsung disetujui) → stok tetap 0 → terima 4 kotak di Rp22.000 (tanda "Lebih mahal 10% dari PO"), tempo → stok tepat 4.000 ml, TGH-0001 Rp88.000, toast "Harga naik: Susu segar +10%", PO "Diterima sebagian 4/10" → umur hutang Rp88.000 → bayar Rp50.000 dari bank → sisa Rp38.000 → biaya listrik Rp150.000 tunai → laba rugi menunjukkan beban Rp150.000 dan laba bersih (Rp150.000) → neraca seimbang, 3 cek silang cocok, hutang Rp38.000 → jurnal pembayaran otomatis tidak bisa dibalik → jurnal manual modal: selisih Rp100.000 menahan tombol posting, setelah seimbang terposting → dibalik sekali, pembalik tidak bisa dibalik lagi.
- CI GitHub untuk commit backend Phase 5 (`2b8cd59`) lulus.

## Screenshot
`/mnt/project-files/tenant-os/phase5-screens/` (data demo Kopi Senja, 2×): 01 PO diterima sebagian + panel, 02 Terima barang dari PO, 03 PO baru, 04 Tagihan & umur hutang, 05 Bayar tagihan, 06 Pemasok + katalog harga, 07 Retur, 08 Laba rugi (+ 08b tooltip grafik), 09 Neraca + cek silang, 10 Arus kas, 11 Jurnal, 12 Jurnal manual, 13 Bagan akun & buku besar, 14 Biaya, 15 Kas & bank, 16 Tutup buku, 17–18 tampilan HP; e5-01..06 dari tes e2e.

Data demo Kopi Senja (`scripts/phase5-demo.mjs`): modal awal Rp54 jt, 4 pemasok, 4 PO (draf, disetujui, diterima sebagian dengan harga kopi +7,2%, diterima lengkap dengan susu +8%), retur 2 kotak susu, pembayaran sebagian, 8 biaya (satu tempo sudah telat), setoran kas ke bank.

## Bug ditemukan & diperbaiki saat pengujian
- Pembuatan jurnal gagal karena baris anak membawa `tenant_id` pada relasi komposit → dihapus dari nested create (jurnal, PO, retur).
- Pesan error antrean jurnal terpotong di bagian awal sehingga penyebabnya hilang → simpan 600 karakter terakhir.
- Tanda +/− terbalik pada jurnal HPP penjualan/waste → ditemukan saat review sebelum dijalankan.
- Membalik jurnal pembalik memberi pesan "jurnal otomatis" → sekarang `JOURNAL_IS_REVERSAL` dicek lebih dulu.
- Kas outlet demo minus karena penerimaan Phase 4 dibayar tunai tanpa modal awal → data demo mencatat modal, dan layar Arus kas / Kas & bank memberi petunjuk "catat modal/setoran" bila saldo kas minus.
- Label "Dibayar dari" di dialog bayar tagihan tidak terbaca pembaca layar (nama aksesibel berbeda) → diperbaiki (ditemukan oleh e2e).
- Cek visual: nomor PO terbungkus dua baris, kolom progres membuat tabel sempit (sekarang hanya di layar lebar, persen di kolom status), ringkasan per pemasok terpotong, metrik laba rugi terbungkus, tabel per akun di arus kas meluber ke kanan, ikon hapus katalog turun baris, header Keuangan di HP rata kanan. Semua diperbaiki dan difoto ulang.
- Tes Phase 4 menyesuaikan label baru "Nama toko (opsional)" di dialog Terima barang.

## Improvisasi (dicatat juga di autopilot-log)
- Antrean jurnal yang diisi trigger database (bukan menjurnal di jalur kasir): kasir tidak melambat, tepat sekali, dan setiap laporan menampilkan status "Semua transaksi sudah dijurnal" / "n sedang dijurnal" / "gagal, dicoba lagi".
- Permintaan pembelian (PR) disatukan dengan PO draf/diajukan; penyetuju otomatis menyetujui PO-nya sendiri.
- Katalog harga pemasok + riwayat + peringatan harga naik; PO terisi dari katalog dan saran restock.
- Pita umur hutang, kolom periode lalu, cek silang neraca dengan buku pembantu, neraca saldo, arus kas metode langsung yang direkonsiliasi.
- Tutup buku yang menggeser transaksi otomatis terlambat ke hari buka dan menyimpan tanggal aslinya.
- Pindah dana dengan potongan (pencairan gateway bersih setelah fee).
- Tautan silang di mana-mana: tagihan → PO, jurnal → sumber, laporan → buku besar, detail pesanan bisa dibuka lewat `?id=`.
- Warna grafik divalidasi (kontras dan buta warna, mode terang + gelap) dan menjadi token `--chart-pos/neg/3`.

## Belum / keputusan terbuka
- Ekspor CSV/Excel/PDF laporan: Phase 7 (sekarang tombol Cetak).
- Pembayaran pesanan sebagian dijurnal saat lunas penuh; pembayaran gateway lebih bayar yang berstatus "perlu dicek" belum dijurnal.
- Batal pembayaran pemasok dan membuka kembali periode yang sudah ditutup belum ada.
- Penyusutan aset, rekonsiliasi mutasi bank dan impor laporan settlement gateway belum ada (sekarang lewat jurnal manual / pindah dana).
- Waste dan selisih opname dimasukkan ke bagian HPP; jurnal waste dibuat per bahan.
