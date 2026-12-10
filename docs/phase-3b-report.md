# Laporan Phase 3b — Self-order QR, bayar di kasir

Tanggal: 2026-12-09 · Branch: `claude/project-thread-u6l5np` (PR #3) · Dikerjakan otomatis atas persetujuan penuh bara. Belum ada deploy ke VPS.

Alur bara: tamu memindai QR di meja → memesan dari HP → mendapat **kode pesanan + QR** → membayar di kasir (kasir mengetik atau memindai kode) → pesanan masuk dapur setelah lunas → halaman tamu berubah sendiri sampai **Siap**.

## Selesai

| Area | Isi |
|---|---|
| QR per meja & konter | Satu QR per meja (pesanan otomatis bertanda meja) dan satu QR konter per outlet untuk antrean/bawa pulang. Token acak 24 karakter, bukan nomor meja. **Ganti QR** mencabut kode lama (foto/cetakan lama langsung mati); pesanan yang sudah masuk tidak terpengaruh |
| Menu tamu (`/o/<token>`) | Mobile-first: header outlet + meja, kategori lengket, foto/inisial, tanda Habis, lembar pilihan (wajib/opsional, maks.), catatan per item, keranjang lengket, ringkasan dengan service & pajak dari mesin harga yang sama dengan POS/API, nama wajib, HP opsional, catatan pesanan. Keranjang tersimpan di tab, nama/HP diingat di HP tamu saja |
| Halaman status (`/t/<token>`) | Kode besar + QR untuk kasir, total yang harus dibayar, hitung mundur batas bayar (merah < 3 menit), langkah Terkirim → Bayar di kasir → Dibuat → Siap, status per item. **Siap**: banner hijau, getar, bunyi, judul tab berubah. Kedaluwarsa/batal: penjelasan + "Pesan lagi". Diperbarui tiap 5 detik |
| Kasir (POS) | Menu rail **Self-order** dengan jumlah yang menunggu bayar. Layar antrean: kode, nama, meja/takeaway, umur, HP tersamar, isi pesanan, sisa waktu, total. Cari dengan ketik kode, **scanner USB/Bluetooth** (langsung dari layar kasir tanpa klik apa pun), atau **kamera** tablet (BarcodeDetector, bila tersedia). Membuka kode menahan pesanan 10 menit supaya tidak kedaluwarsa saat dibayar. Bunyi + toast saat pesanan QR baru masuk. Badge **QR n** di meja pada denah |
| Kedaluwarsa | Outlet "kirim ke dapur setelah lunas": pesanan QR yang belum dibayar batal otomatis setelah X menit (atur 5–240, default 15). Pembayaran ditolak (`ORDER_EXPIRED`) begitu lewat waktu. Penyapu berjalan tiap 30 detik, satu instance sekaligus (kunci Redis), tidak membatalkan pesanan yang sedang menunggu QRIS. Outlet "bayar belakangan" tidak memakai kedaluwarsa: pesanan QR langsung ke dapur dan masuk ke tagihan meja yang terbuka |
| Buat ulang | Pesanan QR yang kedaluwarsa bisa dimuat ke keranjang kasir dengan satu tombol (harga dihitung ulang dari menu saat ini; item habis dilewati dan disebutkan) |
| Tiket dapur per stasiun | Cetak tiket dapur dari POS kini satu lembar per stasiun (Bar, Dapur, …) dengan pemisah halaman, meja/takeaway besar, jumlah, pilihan, catatan, tanda QR |
| Back-office | Halaman **QR self-order**: kartu QR per meja + konter, Cetak satu/semua (A4, 6 kartu per halaman dengan pita rust), salin tautan, buka menu tamu, ganti QR. Pengaturan per outlet (dialog Pajak, service & self-order): aktif/nonaktif, batas bayar, QR konter menerima bawa pulang |

## Keamanan & privasi
- Token QR hanya bisa membaca menu dan membuat pesanan, **tidak pernah membaca pesanan**. Status pesanan memakai token pelacak terpisah (32 karakter) per pesanan.
- Tampilan tamu tanpa id internal dan tanpa nomor HP. Antrean kasir menampilkan HP tersamar (`0812••••890`); nomor lengkap hanya di detail pesanan untuk staf.
- Harga dihitung ulang di server; total yang berbeda ditolak (`TOTAL_MISMATCH`), menu habis/pilihan tidak valid ditolak.
- Kirim ulang yang sama (jaringan putus) tidak membuat pesanan ganda (`clientRef`).
- Batas laju: per IP longgar (tamu satu kafe berbagi IP Wi-Fi), per QR meja 15 pesanan / 10 menit, QR konter 120, maksimal 30 pesanan belum bayar per QR, token salah dihitung per IP.
- Halaman tamu `noindex` dan `Referrer-Policy: no-referrer` agar token tidak bocor.
- RLS + FORCE di tabel baru; kode pesanan hanya dicari di outlet sendiri; perangkat bisnis lain mendapat 404.

## Migrasi
- `20261209020000_self_order`: tabel `self_order_points`, kolom self-order di `orders` dan `outlet_sales_settings`, `created_by` boleh kosong hanya untuk channel `self_order`, CHECK, indeks antrean, indeks unik parsial (satu QR aktif per meja/konter), RLS, grant.

## Hasil pengujian aktual (2026-12-09, PostgreSQL 16 + Redis sungguhan)
- `apps/api`: **86 lulus** di 9 file. 6 tes baru: menu QR tanpa data internal + mati bila nonaktif + meja hanya dine-in; pesanan tamu dengan total dicek server, kirim ulang idempoten, tampilan tamu tanpa id/HP, antrean kasir (HP tersamar), badge meja, cari kode, bayar tunai → masuk dapur, halaman tamu ikut berubah; token QR tidak bisa membaca pesanan, ganti QR mematikan cetakan lama, kode tidak bisa dicari bisnis lain, izin kelola QR; kedaluwarsa (tahan 10 menit saat dibuka kasir, bayar ditolak, penyapu membatalkan sekali, audit `order.expired`); outlet bayar belakangan (langsung ke dapur, tanpa kedaluwarsa, masuk tagihan meja); batas 15 pesanan per QR meja.
- `packages/domain`: **16 lulus**. `packages/contracts`: **6 lulus**. Typecheck API dan web bersih.
- E2E Playwright (Chromium): **4 lulus** (Phase 1, 2, 3, dan 3b baru). Phase 3b: owner mengaktifkan self-order dan membuat QR meja A1 → tamu di HP memesan Kopi Susu (total Rp23.100 sama di HP dan server) → kode diketik "scanner" di POS → bayar uang pas → halaman tamu berubah ke Lunas sendiri. Catatan jujur: pada satu putaran penuh setelah server dev baru dinyalakan, tes Phase 1 sempat gagal karena halaman `/app` masih dikompilasi (> 5 detik); diulang di server yang sudah hangat: lulus.
- Skrip tangkapan layar: scanner membuka pesanan **150 ms** setelah Enter.

## Screenshot
`/mnt/project-files/tenant-os/phase3b-screens/`: g01–g08 (HP tamu: menu, pilihan, keranjang, checkout, status menunggu bayar, lunas, **siap**, kedaluwarsa), p01–p06 (POS: badge, antrean, detail self-order, struk, hasil scan, badge QR di denah), b01–b03 (halaman QR, pengaturan self-order, lembar cetak A4 PDF + pratinjau).

## Bug ditemukan & diperbaiki saat pengujian
- Esc di detail pesanan POS kembali ke daftar, bukan menutup: Modal POS menyimpan handler tutup yang lama saat isinya berganti (memuat → tampil). Sekarang Esc selalu memakai handler terbaru.
- Batas laju awal 12 pesanan / 10 menit per IP akan memblokir kafe ramai (semua tamu satu IP Wi-Fi). Diganti: per IP longgar, batas ketat per QR meja.
- Badge antrean di POS tidak berkurang setelah bayar sampai polling berikutnya → ikut disegarkan oleh event pesanan.
- Lembar cetak QR hilang sebelum sempat dicetak di sebagian browser → lembar tetap ada sampai event `afterprint`.

## Improvisasi (dicatat juga di autopilot-log)
- Scanner USB langsung dari layar kasir (tanpa membuka menu apa pun) dan scan kamera.
- Kasir yang membuka kode menahan pesanan 10 menit.
- Tombol "Buat ulang di kasir" untuk pesanan QR yang kedaluwarsa.
- Badge "QR n" di meja pada denah POS.
- Batas bayar hanya berlaku untuk outlet bayar-dulu; outlet bayar-belakangan langsung ke dapur dan masuk tagihan meja terbuka.
- Halaman status: getar + bunyi + judul tab saat Siap; "Pesan lagi" dan "Tambah pesanan lain".
- Kartu QR cetak A4 siap tempel.

## Belum / keputusan terbuka
- **Login pelanggan**: dibangun sesuai rekomendasi (tanpa login: nama wajib, HP opsional). Login/OTP untuk riwayat, review, dan loyalty menunggu keputusan bara dan penyedia OTP/WhatsApp (Phase 6).
- Notifikasi "siap" lewat WhatsApp butuh penyedia; saat ini lewat halaman status (getar/bunyi).
- Pembayaran online dari HP tamu, review per menu, loyalty: Phase 6.
- Halaman tamu memakai polling 5 detik (bukan socket) supaya tamu tidak membuka koneksi real-time ke server; cukup untuk status pesanan.
