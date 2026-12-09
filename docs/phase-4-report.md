# Laporan Phase 4 — Stok, resep & HPP

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS.

Inti phase ini: **setiap penjualan mengurangi stok bahan sesuai resep**, setiap perubahan stok tercatat di buku besar, dan setiap pesanan punya HPP. Saldo stok hanya ringkasan dari buku besar itu.

## Selesai

| Area | Isi |
|---|---|
| Buku besar stok | Satu tabel pergerakan append-only untuk 9 jenis: saldo awal, penerimaan, penjualan, waste, transfer keluar/masuk, selisih opname, koreksi, retur pembelian. Tiap baris menyimpan jumlah, HPP per satuan, nilai, saldo setelahnya, lot yang dipakai, sumber (nomor pesanan, nota, TRF-xxxx, opname #n) dan siapa yang mencatat. Saldo dan HPP rata-rata diperbarui di transaksi yang sama |
| Satuan & angka | Satuan dasar g / ml / pcs; satuan input bebas per bahan (pak = 1000 g, dus = 24 pcs) plus kg dan L otomatis. Jumlah disimpan tepat 3 desimal, HPP per gram boleh pecahan rupiah (Rp0,26/g), nilai dalam rupiah bulat. Tampilan Indonesia: "1,25 kg", "−36 g" |
| HPP | Rata-rata bergerak per lokasi. Sebelum ada penerimaan memakai HPP standar bahan. Stok boleh minus (keputusan Phase 0) dan diberi tanda merah |
| Lot & kedaluwarsa | Bahan bisa dilacak lot + tanggal kedaluwarsa. Pemakaian dan waste mengambil lot yang paling cepat kedaluwarsa (FEFO). Tanda "Kedaluwarsa ≤ 3 hari" dan tombol Buang per lot |
| Resep berversi | Resep per menu dan per **pilihan tambahan** (Extra shot menambah 18 g kopi ke minuman apa pun, Oat milk menambah susu oat). Baris bisa bersyarat: hanya jika pilihan dipilih / tidak dipilih (susu sapi kecuali Oat milk), dan hanya untuk jenis pesanan tertentu (cup & tutup hanya takeaway). Menyimpan selalu membuat versi baru; bisa dijadwalkan berlaku nanti (mis. ganti pemasok tanggal 1); tidak bisa berlaku mundur |
| Potong stok otomatis | Resep yang berlaku saat pesanan dibuat disalin ke baris pesanan, jadi mengubah resep tidak mengubah pesanan lama. Stok keluar **saat lunas** (default) atau **saat mulai dibuat di dapur** (outlet dengan KDS), diatur per outlet di dialog Pajak & service. Batal setelah dibuat → waste "pesanan batal setelah dibuat"; refund → waste "pesanan direfund" sebanding nominal refund. Bahan tidak pernah kembali ke rak lewat refund |
| HPP per pesanan | Detail pesanan di back-office menampilkan HPP perkiraan (saat dipesan) / aktual (saat stok keluar), penjualan bersih dan margin kotor, plus peringatan bila ada item tanpa resep. **Tidak pernah dikirim ke perangkat kasir** dan hanya untuk role yang boleh melihat stok |
| Penerimaan barang | Tanpa PO (PO masuk Phase 5): pemasok, no. nota, harga per satuan yang diketik (per kg/per dus), lot + kedaluwarsa. Juga mode Saldo awal. Kirim ulang yang sama tidak tercatat dua kali |
| Waste & koreksi | Catat waste beberapa bahan sekaligus dengan alasan (kedaluwarsa, rusak, tumpah, salah buat, lainnya). Koreksi stok dengan alasan wajib. Halaman Waste: total periode, per alasan, 5 bahan terbuang terbesar, daftar catatan |
| Transfer | Antar outlet / gudang: diminta → disetujui → dikirim → diterima. Pengirim yang punya izin setujui langsung tersetujui. Jumlah kirim/terima bisa diubah; kurang terima dicatat waste "hilang saat transfer" di tujuan. Stok pindah dengan HPP lokasi asal, lot ikut |
| Opname | Mulai opname untuk semua bahan atau sebagian. Dihitung bertahap oleh beberapa orang tanpa menutup toko: stok sistem dicatat **saat tiap bahan dihitung**, jadi penjualan selama opname tidak membuat selisih palsu. Hitung buta (stok sistem disembunyikan sampai diisi), satuan bisa dipilih (kg/pak), simpan otomatis. Posting oleh manajer → pergerakan "Selisih opname" + nilai selisih. Satu opname terbuka per lokasi |
| Gudang | Gudang pusat selain lokasi outlet (dibuat otomatis per outlet). Gudang bisa diganti nama dan diarsipkan bila kosong |
| Batas restock | Titik pesan ulang dan stok ideal per lokasi; saran belanja = stok ideal − tersedia |
| Back-office **Stok** | Pemilih lokasi + 7 tab. Tab Stok: filter Perlu restock / Minus / Kedaluwarsa ≤ 3 hari, nilai persediaan, tabel (di rak, dipesan, tersedia, cukup ±n hari, saran restock, nilai) dan panel rincian (HPP rata-rata, pemakaian per hari, per lokasi, lot, batas restock, riwayat). Tab Pergerakan, Transfer, Opname, Waste, Bahan, Lokasi |
| Back-office **Resep & HPP** | Daftar menu dengan harga, HPP dine-in & bawa pulang, food cost (hijau ≤ 35%, kuning ≤ 45%), filter Belum ada resep / Food cost > 35%. Panel editor resep (baris, takaran + satuan, biaya per baris, syarat, jadwal, catatan), **HPP per varian** (semua kombinasi ukuran/susu/suhu/gula, maks. 24) dan Riwayat versi dengan "Salin ke editor". Tab Pilihan tambahan |
| Izin | 8 izin baru: lihat stok, kelola bahan & lokasi, terima barang, waste & koreksi, opname, transfer, setujui (transfer & posting opname), kelola resep. Ditambahkan ke role bawaan: manajer outlet (semua), staf gudang (lihat, terima, koreksi, opname, transfer), keuangan & auditor (lihat) |

## Migrasi
- `20261210000000_stock`: 16 tabel (lokasi, bahan & satuan, saldo, pergerakan, lot, penerimaan + baris, waste, transfer + baris, opname + baris, batas restock, versi + baris resep), kolom resep/HPP di `order_items`, `stock_trigger` di pengaturan outlet, trigger lokasi stok per outlet + backfill outlet lama, indeks unik parsial (satu opname terbuka per lokasi, versi resep unik), CHECK, grant append-only (buku besar, baris penerimaan, versi resep), RLS **FORCE**, izin baru untuk role bawaan.

## Hasil pengujian aktual (2026-12-09, PostgreSQL 16 + Redis sungguhan)
- `apps/api`: **96 lulus** di 10 file. 10 tes baru:
  - menjual 1 latte mengambil espresso, susu dan cup sesuai versi resep yang berlaku saat dipesan (versi baru tidak mengubah pesanan lama);
  - refund tidak mengembalikan bahan ke stok, yang sudah dibuat jadi waste;
  - **100 penjualan paralel** → tepat 100 pergerakan, saldo tepat (−40), jumlah buku besar = saldo;
  - outlet "saat dibuat": bahan dipesan (reserved) sampai mulai dibuat, batal sebelum dibuat = dilepas, sesudah = waste;
  - penerimaan menjaga rata-rata bergerak; waste mengambil lot paling cepat kedaluwarsa atau lot yang dipilih;
  - opname menyimpan stok sistem saat tiap baris dihitung (jual saat opname tidak membuat selisih palsu);
  - transfer: disetujui, dikirim dengan HPP asal, kurang terima = hilang saat transfer, hanya lokasi yang diizinkan;
  - resep menolak pilihan milik menu lain, berlaku mundur, dan syarat pada resep pilihan; bisnis lain tidak melihat apa pun;
  - **setiap tabel bertenant memakai RLS FORCE** (tes gagal bila tabel baru lupa);
  - buku besar, baris penerimaan dan versi resep tidak bisa diubah/dihapus oleh role aplikasi.
- `packages/domain`: **26 lulus** (10 baru: resolusi resep bersyarat, urutan kunci, biaya resep, satuan, format angka, rata-rata bergerak, saran restock, FEFO). `packages/contracts`: **6 lulus**. Typecheck API dan web bersih.
- E2E Playwright (Chromium): **5 lulus** (Phase 1, 2, 3, 3b, dan 4 baru, 54,8 detik). Phase 4: owner baru menambah Biji kopi (Rp250.000/kg) di layar Bahan → menulis resep Kopi Susu 18 g kopi + 150 ml susu (HPP Rp7.500, food cost 37,5%) → Terima barang 1 kg kopi Rp240.000 + 2 L susu Rp22.000 (total Rp284.000) → 2 Kopi Susu terjual → stok jadi 964 g dan 1,7 L, riwayat menunjukkan "#0001 · 2× Kopi Susu" → detail pesanan HPP aktual Rp15.240 → opname hitung buta 950 g → selisih −14 g / −Rp3.360 → posting → stok 950 g.

## Screenshot
`/mnt/project-files/tenant-os/phase4-screens/` (data demo Kopi Senja, 2×): 01–02 Stok + panel rincian, 03 Pergerakan, 04 Transfer dalam perjalanan, 05–06 Opname + lembar hitung buta, 07 Waste, 08 Bahan, 09 Lokasi, 10 Terima barang, 11–14 Resep & HPP (editor, HPP per varian, riwayat, pilihan tambahan), 15 pengaturan "Stok bahan berkurang", 16 HPP & margin di detail pesanan; e4-01..03 dari tes e2e.

## Bug ditemukan & diperbaiki saat pengujian
- HPP tidak ikut di detail pesanan → ditambahkan khusus back-office (bukan kasir).
- Role sistem tidak punya grant di tabel pergerakan → tes memakai konteks tenant, bukan role sistem.
- Cek visual menemukan 10 masalah tampilan, semua diperbaiki: lokasi default jatuh ke gudang (sekarang outlet), "Gudang · Gudang Pusat…" dobel, angka "1.300 pcs" terpotong dua baris, kolom food cost terdorong keluar oleh badge panjang, editor resep terlalu sempit (pilihan bahan terpotong, tombol hapus keluar panel), biaya di editor resep pilihan memakai HPP standar sedangkan daftar memakai rata-rata (sekarang sama-sama rata-rata outlet), tombol aksi turun ke baris sendiri, aksi baris lokasi tidak sejajar, bilah posting opname tembus pandang, margin pesanan terlihat terlalu tinggi bila ada item tanpa resep (sekarang ada peringatan).
- Menu samping makin panjang (16 item) dan bisa melewati tinggi layar laptop → dikelompokkan (Operasional, Menu & stok, Outlet, Bisnis & akses) dan bisa digulir.

## Improvisasi (dicatat juga di autopilot-log)
- Stok **dipesan** (bahan pesanan yang belum keluar) dan **tersedia** = di rak − dipesan.
- **Cukup ±n hari** dari rata-rata pemakaian 14 hari terakhir.
- Opname **hitung buta** dan stok sistem dicatat per baris saat dihitung.
- Resep pilihan tambahan, baris bersyarat, jadwal berlaku, salin versi lama, HPP per varian.
- Batal/refund setelah dibuat otomatis jadi waste dengan alasan sistem.
- Tes invariant: semua tabel bertenant wajib RLS FORCE.
- Panel rincian otomatis terlihat (scroll) di layar < 1280 px saat baris dipilih.
- Navigasi samping berkelompok.

## Belum / keputusan terbuka
- PO, retur pembelian ke pemasok, dan jurnal akuntansi stok: Phase 5 (Uang). Jenis pergerakan "retur pembelian" sudah disiapkan di buku besar.
- Batas food cost (35% / 45%) masih angka umum kedai kopi, belum bisa diatur per bisnis.
- Satuan dasar tidak bisa diubah setelah bahan dibuat (buku besar memakainya); bila salah, arsipkan dan buat bahan baru.
- Notifikasi stok menipis/kedaluwarsa (push/WhatsApp) belum ada; sekarang lewat tanda di halaman Stok. Ringkasan di dashboard: Phase 7.
