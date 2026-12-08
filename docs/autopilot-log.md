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
