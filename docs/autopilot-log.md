# Log kerja otomatis (persetujuan penuh dari bara, 9 Des 2026)

bara memberi persetujuan penuh: lanjut semua phase tanpa ACC per phase, improvisasi boleh bila bermanfaat,
semua tes/tindakan yang butuh bara dikumpulkan di akhir. Tidak ada deploy ke VPS.

## Keputusan dari bara
- Payment gateway dipilih oleh masing-masing client (tenant), bukan oleh platform.
- Pajak & service diatur owner dan manager outlet.
- Konsep visual utama: DNA konsep A (Hospitality Precision) yang juga dipakai website.

## Phase 2+ (tambahan Phase 2)
- Gateway per tenant: tabel `payment_gateways` (RLS), kredensial dienkripsi AES-256-GCM, write-only (API hanya
  mengembalikan petunjuk `••••1234`). Adapter Midtrans (Core API QRIS, signature SHA512) dan Xendit (QR codes
  API 2022-07-31, `x-callback-token`), plus mode uji bertanda tangan HMAC yang hanya aktif bila
  `PAYMENT_ALLOW_MOCK=true` (ditolak di production). Webhook per gateway: `/api/v1/payments/webhooks/{provider}/{gatewayId}`;
  referensi pembayaran = id pembayaran kita dan harus milik tenant pemilik gateway.
- Izin baru `payments.settings` (owner). Manager outlet kini punya `sales.settings` (hanya outlet yang ditugaskan).
- UI: kartu "Pembayaran non-tunai" di Pengaturan bisnis; POS mendukung QR berupa URL gambar (Midtrans).

### Improvisasi
- Warna brand default tenant dipindah dari merah lama `#DC2626` ke rust `#943F2D` (hanya tenant yang belum memilih warna).

### Bug ditemukan & diperbaiki
- Migrasi Phase 2 yang menambah izin ke role tenant lama tidak mengubah apa pun karena `roles` memakai
  FORCE RLS (pemilik tabel pun tidak melihat baris tanpa konteks tenant). Migrasi `20261209000200` melepas FORCE
  sementara dalam transaksi, mengejar izin Phase 2 + yang baru, lalu memasang FORCE lagi.

### Butuh bara / client nanti
- Uji sandbox Midtrans/Xendit dengan akun sungguhan (kunci sandbox client) dan daftarkan URL webhook di dashboard provider.
- Refund untuk pembayaran QRIS masih dicatat manual/tunai; refund lewat API provider belum.

## Phase 3 — Operasional
Laporan lengkap: `docs/phase-3-report.md`.

### Improvisasi
- Font di-host sendiri (bukan Google Fonts saat build): CI dan build di VPS tidak tergantung internet ke Google.
- KDS menyembunyikan tiket yang terlupa > 12 jam.
- Event `catalog`: toggle habis di satu kasir langsung terlihat di kasir lain.
- "Bayar semua" di meja menggabungkan ronde belum bayar lalu membuka pembayaran.
- KDS: daftar "Baru selesai" untuk mengembalikan tiket, bunyi tiket baru opsional, indikator Live/Polling.
- Toast POS/KDS dipindah ke atas tengah agar tidak menutupi tombol bayar/kirim.

### Bug ditemukan & diperbaiki
- CI `next/font/google` gagal (respons Google Fonts tak terduga) → font lokal.
- Socket.IO lewat proxy Next: redirect garis miring + handshake polling tanpa Origin → path tanpa slash, terima `Sec-Fetch-Site: same-origin` saja.
- Outlet bisnis lain untuk owner "semua outlet" dijawab 200 kosong → 404.
- Stasiun diarsipkan tetap default → dilepas.
- Generator OpenAPI menggantung karena koneksi Redis adaptor → ditutup saat shutdown.

### Butuh bara / client nanti
- Pastikan reverse proxy VPS meneruskan WebSocket untuk `/api/v1/rt` (contoh Nginx di `docs/deployment.md`). Tanpa itu layar tetap jalan lewat polling, sedikit lebih lambat.
- Coba layar KDS di tablet dapur sungguhan (jarak baca, sentuhan dengan tangan basah, bunyi).

## Phase 3b — Self-order QR, bayar di kasir
Laporan lengkap: `docs/phase-3b-report.md`.

### Improvisasi
- QR konter (bawa pulang) selain QR per meja; QR konter bisa dimatikan untuk takeaway lewat pengaturan outlet.
- Pemindai barcode USB/Bluetooth di POS bekerja tanpa fokus ke kolom mana pun (deteksi ketikan < 50 ms + Enter),
  plus tombol kamera (BarcodeDetector) untuk tablet tanpa pemindai.
- Saat kasir membuka pesanan dari kode, batas bayar ditahan 10 menit agar pesanan tidak kedaluwarsa di tengah pembayaran.
- Pesanan yang sudah kedaluwarsa bisa "Buat ulang di kasir" (isi keranjang dari pesanan lama dengan harga hari ini).
- Halaman lacak pelanggan: bunyi + getar + judul tab berubah saat pesanan siap; QR kode pesanan agar kasir tinggal scan.
- Badge "QR n" di denah meja POS untuk meja yang punya self-order belum dibayar; bunyi + toast di kasir saat pesanan baru masuk.
- Struk dapur dicetak satu lembar per stasiun.
- Kartu QR cetak (86 mm) dengan nama bisnis + outlet + meja, "Cetak semua QR" sekaligus.
- Indikator dev Next.js dimatikan (`devIndicators: false`) agar tidak muncul di screenshot/demo.

### Bug ditemukan & diperbaiki
- Escape di modal POS kembali ke daftar, bukan menutup (handler lama tertangkap saat konten berganti) → ref ke handler terbaru.
- Batas 12 pesanan/10 menit per IP akan memblokir kafe di belakang satu NAT → per IP 60, per QR meja 15, QR konter 120.
- Lembar cetak QR dihapus sebelum dialog cetak selesai → disimpan sampai `afterprint`.
- Badge antrean self-order di POS tidak berkurang setelah bayar → event `orders` juga menyegarkan antrean.
- Kartu cetak: teks meluber dan pita warna hilang di print → ukuran ulang + `print-color-adjust: exact`.

### Butuh bara / client nanti
- Keputusan: login pelanggan opsional (saran) atau wajib. Saat ini cukup nama + HP opsional.
- Bila nanti ingin OTP/notifikasi WhatsApp: butuh penyedia (mis. WhatsApp Business API) dan kuncinya.
- Pastikan reverse proxy VPS mengisi `X-Forwarded-For` (rate limit per IP) dan isi `PUBLIC_URL` sebelum mencetak QR.
- Uji dengan HP sungguhan (scan QR meja), pemindai barcode USB, dan kamera tablet di kasir.

## Phase 4 — Stok, resep & HPP
Laporan lengkap: `docs/phase-4-report.md`.

### Improvisasi
- Jumlah stok dalam milli-satuan (bilangan bulat) di kode dan `numeric(18,3)` di database; HPP per satuan dasar `numeric(18,4)`
  karena harga per gram sering pecahan rupiah. Nilai tetap rupiah bulat.
- Saldo per (lokasi, bahan) diperbarui dengan `INSERT … ON CONFLICT DO UPDATE` di transaksi yang sama dengan pergerakan;
  bahan selalu dikunci berurutan id agar dua pesanan tidak saling menunggu (deadlock). `maxWait` transaksi Prisma dinaikkan ke 10 detik
  supaya lonjakan penjualan antre, bukan gagal.
- Resep disalin ke baris pesanan saat dipesan (versi yang berlaku saat itu); resep pilihan tambahan bersifat aditif; baris resep
  bersyarat (pilihan dipilih/tidak, jenis pesanan); jadwal berlaku ke depan; tidak bisa berlaku mundur.
- Stok "dipesan" (resep pesanan yang belum keluar, 2 hari terakhir) dan "cukup ±n hari" dari pemakaian 14 hari.
- Opname: stok sistem dicatat per baris saat dihitung; hitung buta di layar; satu opname terbuka per lokasi.
- Batal setelah dibuat → waste `voided`; refund → waste `returned` sebanding nominal; kurang terima transfer → waste `transfer_loss`.
- HPP/margin pesanan hanya untuk anggota dengan izin lihat stok di back-office, tidak pernah ke perangkat kasir.
- Tes invariant: setiap tabel ber-`tenant_id` wajib RLS FORCE (kecuali `sessions`); buku besar, baris penerimaan, versi resep append-only.
- Lokasi stok outlet dibuat oleh trigger database saat outlet dibuat (dan backfill), jadi tidak ada outlet tanpa lokasi.
- UI: navigasi samping dikelompokkan dan bisa digulir; panel rincian otomatis di-scroll ke layar di bawah 1280 px; gudang menyembunyikan
  bahan kosong secara default.

### Bug ditemukan & diperbaiki
- HPP tidak tersedia di detail pesanan → bagian `cogs` khusus back-office.
- Tes append-only: transaksi gagal setelah pernyataan pertama yang ditolak → tiap tabel diuji di transaksi sendiri.
- Cek visual: lokasi default gudang, label "Gudang · Gudang…", angka terbungkus dua baris, kolom food cost terpotong, editor resep sempit,
  biaya editor resep pilihan beda dengan daftar, tombol toolbar turun baris, aksi lokasi tidak sejajar, bilah posting opname tembus,
  margin tanpa peringatan item tanpa resep. Semua diperbaiki dan difoto ulang.

### Butuh bara / client nanti
- Batas food cost hijau/kuning (35% / 45%) masih umum; perlu diputuskan apakah bisa diatur per bisnis.
- Uji dengan data bahan dan resep asli pilot (takaran per menu, harga beli, satuan pemasok).
- Putuskan siapa yang boleh posting opname di pilot (saat ini izin "setujui": owner dan manajer outlet).

## Phase 5 — Uang: pembelian & keuangan
Laporan lengkap: `docs/phase-5-report.md`.

### Improvisasi
- Jurnal otomatis lewat antrean yang diisi trigger database di transaksi yang sama dengan kejadiannya, lalu diproses
  FinancePoster di belakang (kunci Redis). Kasir tidak melambat, tiap transaksi dijurnal tepat sekali walau server restart
  atau berjalan paralel, dan tiap laporan menampilkan status antrean.
- Jurnal tidak bisa diubah/dihapus siapa pun (trigger, owner database pun ditolak); hanya bisa dibalik sekali. Jurnal harus seimbang
  (trigger deferred). Periode tertutup ditolak di database.
- Tutup buku: transaksi otomatis yang terlambat (mis. refund) dicatat di hari buka berikutnya dengan tanggal asli disimpan.
- Permintaan pembelian (PR) disatukan dengan PO draf/diajukan; pengguna dengan izin setujui langsung menyetujui PO-nya sendiri.
- Katalog harga per pemasok + riwayat harga + peringatan harga naik ≥ 5%; PO terisi dari katalog dan dari saran restock Phase 4.
- Penerimaan tanpa PO (dialog Terima barang di Stok) kini bisa memilih pemasok, cara bayar, atau tempo → tagihan.
- Retur pembelian memotong tagihan atau dikembalikan ke kas/bank; selisih kredit vs HPP jadi selisih harga beli.
- Pita umur hutang, kolom periode lalu + Δ di laba rugi, cek silang neraca dengan buku pembantu (persediaan, transfer, hutang),
  neraca saldo, arus kas metode langsung yang direkonsiliasi dengan saldo kas & bank.
- Pindah dana dengan potongan (pencairan payment gateway bersih setelah fee otomatis jadi beban).
- Tautan silang: tagihan → PO, jurnal → sumber, laporan → buku besar; halaman Pesanan, PO, Tagihan, Jurnal dan Akun bisa dibuka lewat `?id=`.
- Warna grafik divalidasi (kontras + buta warna, terang dan gelap) dan dijadikan token `--chart-pos/neg/3`.

### Bug ditemukan & diperbaiki
- Pembuatan jurnal/PO/retur gagal karena baris anak membawa `tenant_id` pada relasi komposit → dihapus dari nested create.
- Pesan error antrean jurnal terpotong di awal → simpan 600 karakter terakhir.
- Tanda +/− terbalik di jurnal HPP penjualan/waste → ditemukan saat review sebelum dijalankan.
- Membalik jurnal pembalik memberi pesan salah → `JOURNAL_IS_REVERSAL` dicek lebih dulu.
- Kas outlet demo minus → data demo mencatat modal; layar Arus kas dan Kas & bank memberi petunjuk bila saldo kas minus.
- Label "Dibayar dari" tidak terbaca pembaca layar (ditemukan oleh e2e) → diperbaiki.
- Halaman Next mengekspor fungsi selain default (`sourceHref`) → build gagal → dijadikan fungsi lokal.
- Cek visual: nomor PO terbungkus, kolom progres menyempitkan tabel, ringkasan pemasok terpotong, metrik laba rugi terbungkus,
  tabel arus kas meluber, ikon hapus katalog turun baris, header Keuangan di HP. Semua diperbaiki dan difoto ulang.

### Butuh bara / client nanti
- Review bagan akun bawaan (34 akun) dan perlakuan PBJT bersama akuntan sebelum pilot.
- Konfirmasi izin: tutup buku hanya owner; bayar tagihan, jurnal manual dan pindah dana butuh "kelola keuangan".
- Batas nilai PO yang butuh persetujuan (saat ini tidak ada batas; yang berizin setujui langsung tersetujui).
- Saldo awal saat go-live: dimasukkan lewat jurnal manual (modal, kas, bank, hutang lama) dan stok awal lewat opname.
- Potongan settlement payment gateway saat ini dicatat manual lewat pindah dana.
- Belum: jurnal untuk pembayaran pesanan sebagian (dijurnal saat lunas), pembayaran gateway "perlu dicek", batal pembayaran pemasok,
  buka kembali periode tertutup, penyusutan, rekonsiliasi mutasi bank.
- Uji dengan data pilot asli dan akuntan (laba rugi, neraca, arus kas satu bulan).

## Phase 6 — Pelanggan: member, poin, promo, voucher, ulasan
Laporan lengkap: `docs/phase-6-report.md`.

### Improvisasi
- Satu mesin promo di `packages/domain` untuk kasir (juga offline), HP tamu dan server; server menghitung ulang dan menolak total yang beda.
- Kuota voucher dijaga CHECK database (`used_count <= usage_limit`), bukan hanya di aplikasi; dibuktikan dengan 130 pesanan paralel.
- Buku poin append-only dengan trigger: saldo hanya berubah lewat buku, tidak bisa minus, earn/tukar/clawback sekali per pesanan/refund.
- Promo member hanya di kasir karena nomor HP di halaman QR belum diverifikasi (tanpa OTP). Tamu tetap bisa gabung dan mengumpulkan poin.
- Voucher yang belum berlaku menahan tombol bayar dengan alasan; hadiah/voucher dilepas otomatis bila ditolak server.
- Harga kasir dihitung ulang tiap menit (happy hour).
- Promo dengan urutan hitung sama: promo menu dulu, baru promo pesanan, lalu id (ditemukan lewat e2e: sebelumnya urutan acak per bisnis).
- Kartu member di layar struk dan struk cetak; segmen tersimpan; progres tier; riwayat persetujuan; hak hapus data (UU PDP).
- Bayar dari HP tamu lewat gateway bisnis (opsional per outlet) dan ulasan per menu + kunjungan dengan moderasi beralasan.
- Playwright 1 worker + batas tunggu 10 detik: semua spec memakai satu server dev, dua sekaligus membuat Phase 3 kadang gagal.

### Bug ditemukan & diperbaiki
- CHECK `orders_money`/`order_items_money` lama menolak pesanan berpromo → didefinisikan ulang dengan `promo_discount`.
- `sum()` SQL kembali sebagai Decimal → cast `::bigint`.
- Cek voucher kasir menjawab 201 → 200.
- Urutan promo dengan prioritas sama tidak pasti (total Rp56.100 vs Rp56.439 di dua bisnis) → urutan jenis promo sebagai pemecah seri.
- Cek visual: ulasan kunjungan berulang per menu, placeholder huruf besar, chip voucher terpotong, kode voucher terpotong,
  pesan voucher dobel, toast dengan kurung bertingkat, langkah bayar saat tamu bisa bayar dari HP.

### Butuh bara / client nanti
- Penyedia OTP/WhatsApp untuk verifikasi member di HP tamu dan pesan promo/ulang tahun.
- Perlakuan akuntansi poin (sekarang diskon saat ditukar, tanpa pendapatan ditangguhkan): cek dengan akuntan.
- Default program poin dan tier untuk pilot; kebijakan moderasi ulasan; kebijakan pembulatan total rupiah.

## Phase 7 — Insight: dashboard, analitik, prakiraan, ekspor (tanpa AI)
Laporan lengkap: `docs/phase-7-report.md`.

### Improvisasi
- Cocok-jurnal sebagai fitur di dashboard (cocok / sedang dijurnal / selisih), dicek ulang tiap 5 detik saat jurnal belum menyusul.
- HPP menu dengan biaya sebagian diperkirakan dengan biaya per porsi yang sama dan cakupannya ditampilkan; menu tanpa biaya sama sekali
  dilaporkan sebagai "HPP belum lengkap" (sorotan + catatan di KPI), bukan food cost 0% diam-diam.
- Sorotan berbasis aturan pengganti asisten AI (penjualan ±5%, hari & jam tersibuk, food cost ±1 poin + bahan yang naik, HPP belum
  lengkap, refund ≥ 3%, menu terlaris, menu tidak terjual, stok di bawah batas / hampir kedaluwarsa).
- Prakiraan dengan asumsi tertulis dan uji ketepatan 14 hari; promo dengan vs tanpa promo diberi catatan korelasi, bukan sebab.
- Excel ditulis sendiri (SpreadsheetML + fflate) tanpa pustaka spreadsheet; CSV aman dari formula injection; font PDF dibundel (OFL).
- Ekspor juga untuk laba rugi, neraca, arus kas Phase 5; setiap ekspor masuk audit log dengan filternya.
- Tombol Ekspor di kepala halaman Analitik (tab yang terbuka menentukan laporannya), supaya baris filter muat di layar 1440 px.
- Data demo: 56 hari pesanan lewat API asli lalu tanggal digeser di DB dev; gateway mock dipakai sementara (placeholder Midtrans
  dikembalikan); jam pesanan 9 Des disebar; riwayat member disebar ke 160 member baru dengan cache poin/kunjungan/belanja/tier dihitung
  ulang (`phase7-members.sql`).

### Bug ditemukan & diperbaiki
- Dist API lama membuat HPP menu kosong (vitest membaca source, jadi tes lulus) → build ulang sebelum dev server.
- Generator demo berhenti di menu habis → hanya menu tersedia, DB dipulihkan dari dump.
- E2E: daftar filter tersimpan 60 detik (kategori baru belum muncul) → dimuat ulang tiap Analitik dibuka; dashboard tidak memperbarui
  status "sedang dijurnal" → cek ulang tiap 5 detik.
- Sorotan "hari tersibuk" dengan data 1 hari, dan food cost 0% tanpa resep → syarat ≥ 3 hari berbeda; sorotan HPP belum lengkap.
- Cek visual: peta jam menyempit, label matriks bertumpuk, label sumbu terlipat, batang peringkat tidak sama panjang (tidak bisa
  dibandingkan), Ekspor turun sendirian ke baris kedua, kolom kosong di kartu outlet, angka tanpa titik ribuan.
- E2E Phase 1 memeriksa teks halaman penyiapan lama → sekarang memeriksa banner penyiapan di dashboard.

### Butuh bara / client nanti
- Siapa yang boleh mengekspor (default: owner, manajer outlet, staf keuangan, auditor).
- Ambang sorotan dan target food cost per bisnis.
- HPP perkiraan untuk cakupan sebagian: cukup, atau wajib 100% berbiaya.
- Prakiraan tanpa kalender libur/Ramadan/acara; laporan terjadwal via email/WhatsApp butuh penyedia pengiriman.
- Uji dengan data pilot asli (riwayat demo sintetis).

## Phase 8 — Lapangan: offline, printer, laci kas (+ permintaan bara 10 Des: tampilan & tutorial)

Commit: 4c4ac3c, 74c05d2 (offline), cffcbfc (laci API), 7337b8f (printer + laci UI), b0020ee (tampilan, logo, tutorial), 8754b7e (notifikasi),
3516ee0 (PWA, keamanan, backup). Detail: `docs/phase-8-report.md`.

### Improvisasi
- Sinkron offline "tandai, jangan tolak": harga/promo/stok yang berubah saat offline tetap dicatat dan masuk antrean
  tinjau (`/app/orders?offline=flagged`); hanya hal yang tidak mungkin benar (produk tak dikenal, total tidak cocok,
  kunci dipakai ulang) yang ditolak.
- PIN offline: verifikasi PBKDF2 disimpan di perangkat (14 hari, kunci 5 menit setelah 5 salah), supaya kasir bisa
  masuk saat internet putus tanpa menyimpan PIN asli.
- Laci kas opsional per perangkat (tidak pernah menghalangi jualan), hitung per pecahan uang, selisih otomatis ke jurnal
  (beban/pendapatan lain-lain) dan butuh PIN manajer; laporan laci tercetak.
- Printer langsung dari browser (WebUSB/Web Serial/Web Bluetooth) dengan encoder ESC/POS sendiri (teks ASCII aman,
  32/48 kolom); jalur "dialog cetak browser" tetap default. Tes e2e memakai printer serial palsu yang membaca byte.
- Tampilan per orang (bukan per bisnis): warna aksen bebas RGB disesuaikan otomatis agar kontras teks lolos WCAG AA;
  ukuran tulisan Kecil/Sedang/Besar juga berlaku di layar kasir dan dapur; disimpan di akun (ikut ke semua perangkat)
  dan dipasang sebelum halaman tampil (tanpa kedipan warna).
- Warna bisnis dari logo: palet diambil dari logo saat upload (server) dan di browser; warna brand menjadi tema default
  semua orang di bisnis itu.
- Tutorial: menyesuaikan role (langkah untuk menu yang tidak bisa dibuka dilewati), bisa Lewati/Esc, diulang dari menu
  akun / Pengaturan kasir. Tidak muncul otomatis di browser otomatis (tes) kecuali diminta.
- Tombol Esc di dialog kasir dipasang sebelum frame pertama (layout effect), ditemukan oleh tes e2e di build produksi.

### Bug ditemukan & diperbaiki
- Rute `orders/offline-review` bentrok dengan `orders/:id` → dipindah ke `sales/offline-review`.
- `sum(bigint)` Postgres jadi numeric/Decimal → nilai uang laci salah tipe; di-cast `::bigint`.
- Izin `pos.drawer`/`cash.manage` tersaring di sesi PIN perangkat → ditambahkan ke daftar izin perangkat.
- Saat menyisipkan endpoint preferensi, dekorator `@AllowMfaPending` pindah ke endpoint baru: `/auth/me` gagal saat MFA
  tertunda dan sesi setengah-login bisa menulis preferensi. Diperbaiki + tes regresi.
- Form pengaturan bisnis mereset warna dari logo setiap kali data dimuat ulang (setelah upload sampul) → reset hanya
  saat profil tersimpan berubah.
- Image web produksi tidak menyalin `public/` (service worker, manifest, ikon) → Dockerfile diperbaiki.

### Pusat notifikasi (bara memilih "Semua fitur lengkap", commit 8754b7e)
- 9 jenis: pesanan QR menunggu bayar, stok menipis, bahan hampir/sudah kedaluwarsa, PO menunggu persetujuan, tagihan
  pemasok jatuh tempo/lewat, refund, aktivitas mencurigakan (selisih laci, ≥3 pembatalan oleh satu orang sehari),
  transaksi offline perlu ditinjau, ringkasan kemarin (muncul jam 07.00 waktu bisnis).
- Improvisasi: notifikasi tidak dikirim dari tiap fitur, tetapi dari pemindai tiap 60 detik (dan saat lonceng dibuka)
  yang menulis satu baris per fakta dengan kunci unik, jadi tidak pernah dobel walau ada beberapa replika API (kunci
  Redis). Siapa yang melihat ditentukan izin role + outlet; tiap orang bisa mematikan jenis tertentu; status dibaca per
  orang. Notifikasi lebih dari 60 hari dihapus otomatis.
- Bug: role sistem pemindai belum punya izin baca beberapa tabel sumber → migrasi `20261217000001` (hanya SELECT).

### Butuh bara / client nanti
- Coba printer thermal sungguhan (USB di Android/ChromeOS/Linux, Bluetooth BLE, Serial/COM di Windows) dan laci kas.
- Printer jaringan (LAN, port 9100) belum bisa dari browser; perlu jalur "dialog cetak browser" atau jembatan lokal.
- Uji offline nyata di outlet: cabut Wi-Fi saat ramai, lalu cek antrean tinjau di back-office.

## Phase 9 — Rilis

### Dikerjakan
- Tes keamanan otomatis: semua 76 tabel data tenant ber-RLS, role aplikasi tidak bisa membaca hash password, rahasia
  MFA, atau sesi; tulis dari browser wajib Origin yang benar; header pengaman.
- Skrip `infra/scripts/init-env.sh` (rahasia acak), `backup.sh` (dump terverifikasi + gambar, rotasi 14 hari),
  `restore.sh` (konfirmasi, satu transaksi). Restore dilatih: jumlah pesanan, jurnal, tabel RLS dan policy identik.
- Build produksi web + API, seluruh e2e dijalankan di build produksi (termasuk buka ulang kasir saat offline lewat
  service worker).
- Panduan setup VPS pertama kali: `docs/deploy-vps.md`.
- Load test `infra/scripts/loadtest.mjs` (membuat bisnis uji sendiri): 12 kasir paralel + 3 pembaca back-office selama
  60 detik, 10% transaksi sengaja dikirim dua kali. Hasil lokal (4 vCPU, API 1 proses, Postgres + Redis di mesin yang
  sama): 2.784 penjualan lunas (45,6/detik), 0 error, 0 duplikat pesanan/pembayaran. p95: buat pesanan 343 ms, bayar
  tunai 149 ms, daftar pesanan 72 ms, notifikasi 62 ms, dashboard 2,2 detik (dashboard menghitung ulang agregat saat
  data terus bertambah; untuk kafe nyata yang jauh lebih sepi ini wajar, tapi dicatat).

### Butuh bara
- Merge PR #1 → #2 → #3 ke `main`, lalu ikuti `docs/deploy-vps.md` (domain, deploy key, reverse proxy, backup).
- Uji penerimaan (UAT) dengan data dan perangkat pilot; jalankan `loadtest.mjs` sekali di VPS sungguhan (angka lokal
  di atas bukan angka VPS).
- Lupa password belum bisa direset sendiri: butuh penyedia email (SMTP, mis. Brevo/Mailgun/SES) untuk tautan reset.
  Sebelum itu ada, owner sebaiknya menyimpan password di password manager dan mengaktifkan MFA.
