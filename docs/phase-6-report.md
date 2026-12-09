# Laporan Phase 6 — Pelanggan: member, poin, promo, voucher, ulasan

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS.

Inti phase ini: **satu mesin promo yang sama** dipakai kasir (juga saat offline), halaman QR tamu dan server. Server menghitung ulang setiap pesanan dan menolak bila totalnya beda. **Poin hanya berubah lewat buku poin** yang tidak bisa diubah. **Kuota voucher dijaga database**, jadi voucher berkuota 100 tidak bisa dipakai ke-101 kali walau dipakai bersamaan di banyak kasir. **Total tidak pernah minus.**

## Selesai

| Area | Isi |
|---|---|
| Member | Daftar hanya dengan persetujuan pelanggan (UU PDP), dicatat di riwayat persetujuan yang tidak bisa diubah. Nomor HP dinormalkan (`0812…`, `62812…`, `+62 812…` dianggap sama, satu nomor satu member per bisnis), di kasir nomor ditampilkan tersamar (`0812••••101`). Nama, email, tanggal lahir, outlet langganan, catatan, kode referral 6 huruf, setuju info promo (bisa dicabut, tercatat). **Hak hapus data**: nama, nomor, email, tanggal lahir, catatan dan komentar ulasan dihapus permanen, angka penjualan tetap ada tanpa nama, sisa poin hangus |
| Poin | 1 poin per kelipatan belanja bersih (setelah promo dan diskon, sebelum pajak & service), dikali kelipatan tier. Masuk saat pesanan lunas, kembali saat pesanan dibatalkan, ditarik sebagian saat refund (sebanding). Hangus setelah n bulan tanpa aktivitas poin (diatur owner). Bonus referral untuk yang mengajak dan teman baru, sekali, pada pesanan lunas pertama teman. Koreksi manual dengan alasan (audit log) |
| Buku poin | Append-only: database menolak saldo negatif (`POINTS_INSUFFICIENT`), perubahan atau penghapusan baris (`APPEND_ONLY`), dan perubahan saldo di luar buku (`POINTS_LEDGER_ONLY`). Earn, tukar, pembalik tukar dan clawback refund masing-masing hanya sekali per pesanan/refund (indeks unik) |
| Tier | Dihitung dari belanja bersih 365 hari terakhir dan diperbarui setiap transaksi; kelipatan poin, warna, keterangan keuntungan, progres ke tier berikutnya di panel member |
| Hadiah tukar poin | Potongan rupiah atau menu gratis (satu porsi menu itu menjadi gratis bila ada di pesanan). Satu hadiah per pesanan; batal pesanan mengembalikan poinnya |
| Segmen | Filter cepat (ulang tahun bulan ini, lama tak datang 60 hari, langganan ≥ 5×, setuju info promo) dan segmen tersimpan yang dihitung ulang setiap dibuka |
| Promo otomatis | 5 jenis: potongan % pesanan, Rp pesanan, % menu, Rp per menu, beli X gratis Y. Syarat: outlet, kanal (kasir/QR), jenis pesanan, hari, jam (boleh lewat tengah malam), tanggal, minimal belanja, semua/member/tier tertentu, hanya dengan voucher. Boleh digabung atau eksklusif + urutan hitung; mesin memilih kombinasi dengan potongan terbesar untuk tamu. Pratinjau langsung di dialog. Daftar promo dengan status (berjalan, terjadwal, dijeda, selesai), pesanan dan potongan 30 hari, penjualan terkait, pesanan terakhir |
| Voucher | Satu kode untuk dibagikan, atau banyak kode sekali pakai dengan awalan (unduh CSV). Kuota total, maks. per member, tanggal berlaku, nonaktifkan. Alasan ditolak dijelaskan (kuota habis, belum berlaku, minimal belanja kurang Rp…, perlu member). Tebakan kode yang salah dari HP tamu dibatasi |
| Kasir | Tombol Member: cari nomor HP (format apa pun) atau nama, atau daftar member baru dengan centang persetujuan. Kartu member (tier, kunjungan, ulang tahun, saldo poin), Tukar poin, Voucher. Baris Promo/Voucher/Tukar poin di rincian dan perkiraan "+n poin setelah lunas". Harga dihitung ulang tiap menit (happy hour mulai/selesai). Voucher yang belum berlaku menahan tombol bayar dengan alasannya. Struk cetak dan layar struk menampilkan hemat promo, member, poin masuk dan saldo |
| HP tamu (QR) | Pita promo yang berlaku, rating menu (≥ 3 ulasan), kotak kode voucher, gabung member dengan nomor HP + persetujuan + kode referral (perkiraan poin), baris promo di checkout dan pelacakan. **Bayar dari HP** (QRIS/e-wallet lewat gateway milik bisnis, bila outlet mengaktifkan): webhook bertanda tangan menandai lunas dan mengirim ke dapur. **Ulasan** per menu + kunjungan, sekali per pesanan, setelah lunas dan siap, paling lambat 7 hari |
| Ulasan (back office) | Periode 30/90 hari/1 tahun, rata-rata + sebaran bintang, per menu dengan persentase bintang 1–2 (≥ 20% merah), daftar ulasan dengan filter bintang, sembunyikan/tampilkan dengan alasan (izin moderasi) |
| Laporan | Diskon promo, voucher dan tukar poin masuk akun diskon di jurnal penjualan, jadi laba rugi Phase 5 ikut menampilkannya |
| Izin | 5 izin baru: lihat pelanggan, kelola pelanggan, kelola program poin, kelola promo & voucher, moderasi ulasan. Owner semua; manajer outlet lihat/kelola pelanggan + moderasi; auditor lihat. Kasir memakai member, voucher dan hadiah lewat sesi kasir |

## Migrasi
- `20261212000000_customers`: 14 tabel baru (pengaturan poin, tier, member, riwayat persetujuan, buku poin, hadiah, referral, segmen, promo, voucher, pemakaian voucher, promo per pesanan, ulasan menu, ulasan kunjungan), kolom `promo_discount` di pesanan dan item, `customer_id` di pesanan, `self_order_pay_online` di pengaturan outlet. CHECK uang pesanan dan item didefinisikan ulang dengan `promo_discount` (net tidak boleh negatif), CHECK kuota voucher (`used_count <= usage_limit`), format nomor HP, status hapus data, rating 1–5 + alasan sembunyi. Trigger: buku poin mengubah saldo dan menolak minus, buku poin dan persetujuan append-only, saldo hanya lewat buku. Indeks unik "sekali saja" untuk earn/tukar/pembalik/clawback/referral. RLS FORCE, grant (buku poin, persetujuan dan promo per pesanan hanya SELECT/INSERT), izin baru ke role bawaan.

## Hasil pengujian aktual (2026-12-09, PostgreSQL 16 + Redis sungguhan)
- `apps/api`: **120 lulus** di 12 file (14 tes baru di `customers.test.ts`):
  - kasir mendaftarkan member hanya dengan persetujuan, nomor tersamar, ketemu dengan format nomor apa pun; hak hapus data;
  - poin masuk saat lunas (× tier), tukar hadiah, batal mengembalikan poin, refund menarik bagiannya; database menolak saldo minus, edit buku dan perubahan saldo di luar buku; referral sekali; poin hangus;
  - promo otomatis mengikuti outlet, jam, tier dan aturan gabung; kasir dan server sama; laba rugi menampilkan diskon;
  - **voucher berkuota 100 tidak bisa dipakai ke-101 kali di bawah 130 pesanan paralel**; limit per member, minimal belanja dijelaskan, batch kode sekali pakai, bisnis lain tidak bisa memakainya;
  - **token QR meja tidak bisa membaca atau menyentuh pesanan meja lain** lewat endpoint tamu mana pun;
  - tamu gabung member dan dapat poin setelah lunas; promo member tidak pernah berlaku untuk tamu; voucher publik di HP, voucher member hanya di kasir, tebakan salah diblokir; ulasan sekali per pesanan dan bisa disembunyikan dengan alasan; bayar dari HP lewat webhook bertanda tangan masuk dapur.
- `packages/domain`: **47 lulus** (17 tes promo & poin, termasuk urutan promo dengan prioritas sama). `packages/contracts`: **6 lulus**. Typecheck API dan web bersih, `next build` lulus.
- E2E Playwright (Chromium): **7 lulus** (Phase 1–5 + Phase 6 baru). Phase 6: owner baru mengaktifkan poin (1 poin / Rp10.000), hadiah "Potongan Rp5.000" 10 poin, promo "Member kopi 10%" khusus member, promo voucher Rp5.000 dengan kode HEMAT5 kuota 1, member Wulan Sari (gagal tanpa persetujuan, berhasil dengan persetujuan), koreksi +20 poin → kasir: takeaway 2 Kopi Susu + 1 Croissant = Rp71.500 tanpa member → pasang member, promo jalan sendiri, voucher `hemat5`, tukar poin → **Rp56.100, server menerima total yang sama**, struk: saldo 15 poin (20 − 10 + 5) → HEMAT5 dipakai lagi: "Kuota voucher sudah habis" → back office: saldo 15 di buku poin, promo terpakai Rp4.000, HEMAT5 1/1 "Kuota habis".

## Screenshot
`/mnt/project-files/tenant-os/phase6-screens/` (data demo Kopi Senja, 2×): 01 Member + panel, 02 Tambah member, 03 Segmen ulang tahun, 04 Program poin (aturan, tier, hadiah), 05 Ulasan, 06 Promo + panel, 07 Dialog promo, 08 Kode voucher, 09–14 kasir (cari member, promo member + B2G1, tukar poin, voucher + hadiah, struk dengan poin, voucher per member ditolak untuk tamu tanpa member), g01–g06 HP tamu (menu dengan promo & rating, checkout dengan voucher + gabung member, pelacakan dengan promo, form ulasan, ulasan terkirim, bayar dari HP); e6-01..04 dari tes e2e.

Data demo Kopi Senja (`/mnt/project-files/tenant-os/scripts/phase6-demo.mjs`, bisa diulang): poin 1/Rp10.000, hangus 12 bulan, referral 25/10; tier Silver, Gold (Rp400 rb, ×1,5), Platinum (Rp1 jt, ×2); 3 hadiah; 7 promo (happy hour, beli 2 croissant gratis 1, QR hemat Rp5.000, Gold 10%, Selamat datang 15% via voucher, kampanye Instagram 30 kode, takjil dijeda); 21 member dengan transaksi, tukar poin, voucher, refund, koreksi; 6 pesanan QR dengan ulasan.

## Bug ditemukan & diperbaiki saat pengujian
- Pesanan dengan promo ditolak database (`orders_money`) karena CHECK lama belum mengenal `promo_discount` → CHECK uang pesanan dan item didefinisikan ulang.
- Jumlah dari `sum()` SQL kembali sebagai Decimal ("money value out of safe range") → di-cast `::bigint`.
- Cek voucher di kasir menjawab 201 → 200.
- **Ditemukan oleh e2e:** dua promo dengan urutan hitung sama diterapkan dalam urutan acak (berdasar id), jadi total bisa Rp56.100 atau Rp56.439 tergantung bisnis. Kasir dan server tetap sama, tapi tidak bisa ditebak pemilik → sekarang promo menu dihitung lebih dulu dari promo pesanan bila urutannya sama, lalu id (tes domain baru).
- Cek visual: ulasan kunjungan tampil berulang di setiap menu pesanan yang sama (sekarang sekali per pesanan), placeholder cari kode voucher huruf besar, chip voucher di HP tamu terpotong, kode voucher terpotong di tengah di pelacakan, pesan voucher di kasir dobel ("pilih pelanggan dulu. Pilih member dulu."), toast voucher dengan kurung bertingkat, langkah "Bayar di kasir" saat tamu bisa bayar dari HP.
- E2E: Phase 3 kadang gagal saat dua tes berjalan bersamaan pada satu server dev → Playwright kini 1 worker dan batas tunggu 10 detik; struk ditutup sampai tidak ada overlay.

## Improvisasi (dicatat juga di autopilot-log)
- Promo member hanya berlaku di kasir: nomor HP di halaman QR tidak diverifikasi (belum ada OTP), jadi siapa pun bisa mengetik nomor orang lain. Tamu tetap bisa mendaftar dan mengumpulkan poin, tapi tukar poin dan promo member di kasir.
- Voucher yang belum berlaku (mis. jam promo lewat, minimal belanja kurang) menahan tombol bayar dengan alasannya, bukan diam-diam hilang dari total.
- Harga di kasir dihitung ulang tiap menit agar happy hour mulai/selesai tanpa menyentuh keranjang.
- Hadiah dilepas otomatis bila poin tidak cukup / hadiah tidak berlaku; voucher dilepas bila ditolak server.
- Kartu member di layar struk dan struk cetak (poin masuk, saldo).
- Segmen tersimpan, quick filter ulang tahun / lama tak datang, progres tier, riwayat persetujuan, hak hapus data.
- Bayar dari HP tamu lewat gateway bisnis (opsional per outlet) dan ulasan per menu dengan moderasi.

## Belum / keputusan terbuka
- Verifikasi nomor HP (OTP WhatsApp/SMS) belum ada, jadi poin tamu tidak bisa ditukar dari HP.
- Kirim pesan promo/ulang tahun ke member (WhatsApp/email) belum ada; segmen sudah siap sebagai daftar sasaran.
- Pembulatan rupiah total (mis. ke Rp100) belum diterapkan; total bisa berakhir Rp…439.
- Date picker di screenshot tampil `mm/dd/yyyy` karena Chromium headless; browser berbahasa Indonesia menampilkan `dd/mm/yyyy`.

### Butuh bara / client nanti
- Penyedia OTP/WhatsApp untuk verifikasi member di HP tamu (dan pesan promo).
- Perlakuan akuntansi poin: sekarang poin menjadi diskon saat ditukar (tidak ada pendapatan ditangguhkan). Cek dengan akuntan.
- Nilai default program poin dan tier untuk pilot (contoh demo: 1 poin / Rp10.000, Silver/Gold/Platinum).
- Kebijakan moderasi ulasan (siapa yang boleh menyembunyikan, alasan apa yang boleh).
- Kebijakan pembulatan total rupiah.
