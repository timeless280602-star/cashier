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
