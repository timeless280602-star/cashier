# TENANT OS — Design System v1 (Hospitality Precision)

Status: **Konsep POS A · Service Atelier disetujui** oleh bara, 9 Des 2026.
Sumber visual: preview https://claude.ai/artifact/G9A1Hhh8KtsiNStiiYDyWM (source `tenant-os/pos-concepts/index.html`).
Menggantikan arahan visual lama "Enterprise Modern Dark UI" (zinc + merah #DC2626, Plus Jakarta Sans). Spesifikasi bisnis, keamanan, arsitektur, dan fitur dari Master Prompt tetap berlaku.

Yang belum final (perlu konfirmasi): aturan pajak/service/urutan diskon, dan foto produk asli.

---

## 1. Prinsip

1. Hospitality Studio × Industrial Precision. POS sekitar 55% operasional, 45% hospitality.
2. Satu shell dan satu set token. Komposisi berbeda per pekerjaan, jadi modul lain tidak meniru POS.
3. Fokus pada tugas: tidak ada sapaan + baris kartu KPI di pembuka halaman, tidak ada card bersarang, pill, gradient dekoratif, glassmorphism, atau glow.
4. Status pembayaran dan status fulfillment selalu tampil terpisah, dengan label teks, bukan warna saja.
5. Brand tenant terpisah dari warna status. Rust/copper TENANT OS tidak dipakai untuk bahaya.
6. Shift tidak wajib. Pembayaran elektronik tidak pernah bisa ditandai lunas manual.

## 2. Token warna

| Token | Terang | Gelap | Pemakaian |
|---|---|---|---|
| `--canvas` | #F2F0EB | #191E1B | latar area kerja |
| `--surf` | #FCFBF8 | #222925 | permukaan utama, rail |
| `--raised` | #FFFFFF | #2D3530 | kontrol, area settle |
| `--muted` | #EAE6DF | #2A312D | header seksi, preview bar |
| `--ink` | #242722 | #F2EFE7 | teks utama |
| `--ink2` | #5C615A | #B7BFB5 | teks sekunder (≥5:1) |
| `--line` | #D8D5CD | #414943 | garis struktural |
| `--line2` | #C4C0B6 | #556058 | border tombol |
| `--edge` | #8F8A80 | #7D877F | border input (≥3:1) |
| `--shell` | #202622 | #121613 | app rail, station strip, tombol gelap |
| `--sink` / `--smut` | #F5F2EA / #B8BDB4 | #F2EFE7 / #AEB6AC | teks di shell |
| `--act` | #943F2D (teks putih) | #D58B70 (teks #1E1410) | aksi utama (Bayar) |
| `--copper` | #BB7053 | #C98262 | aksen non-teks: indikator aktif, garis seleksi |
| `--cpt` | #F6E9E2 | #3A2C25 | latar baris terpilih |
| `--photo` | #E5DDD0 | #3A3530 | latar foto/ilustrasi menu |

Status (teks / latar): ok #2E6B47 / #E3EFE6, warning #7A5300 / #F6EBCF, danger #B3261E / #F8E3E0, info #2D5B8A / #E2EBF4. Versi gelap ada di source preview. Semua pasangan teks yang tercantum sudah dicek ≥4,5:1.

## 3. Tipografi

- Heading & angka besar: **Manrope** 700–800. Teks operasional: **IBM Plex Sans** 400/500/600. Fallback `system-ui, sans-serif`.
- Skala: judul halaman 24–32, seksi 18–22, body 14–16, metadata 12–13, total 28–36 (POS 32).
- Angka: `font-variant-numeric: tabular-nums`, rata kanan di kolom, harga tidak boleh wrap.
- Format uang: `Rp78.000` (integer rupiah, id-ID). Hindari tracked uppercase.

## 4. Geometri

- Spasi dasar 4px: 4/8/12/16/24/32.
- Radius 4–6px kontrol, 10–12px hanya modal/sheet.
- Garis hairline 1px untuk grouping, bukan kartu. Bayangan hanya untuk overlay sungguhan.
- Target sentuh ≥44px, tombol aksi utama POS 52px.
- Ikon: satu keluarga stroke 1.75px, selalu didampingi label jika maknanya tidak umum.
- Motion 120–200ms hanya untuk umpan balik; mati jika `prefers-reduced-motion`.

## 5. Pola signature

- **App rail** (64–68px, graphite): navigasi kerja + badge jumlah; item aktif ditandai garis copper kiri.
- **Station strip**: outlet, perangkat, operator, status sinkron, label data demo/mode. Status penting tidak disembunyikan di menu avatar.
- **Menu contact sheet**: foto 4:3 konsisten, grid dipisah garis 1px; nama + harga selalu terlihat; penanda Habis/Sisa n/Terlaris berupa badge persegi; jumlah di keranjang di pojok foto; toggle ke daftar padat.
- **Service rail** (340–400px): nomor order + status bayar, tipe pesanan, konteks meja/pelanggan, baris item yang bisa dibuka menjadi editor inline, area settle yang selalu terlihat (diskon order, ledger, total, Tahan, Bayar).
- **Ledger rhythm**: baris bergaris, angka rata kanan, detail di inspektor.
- **Status vocabulary**: badge bulat = pembayaran (Belum bayar, Lunas…), badge persegi = fulfillment (Menunggu dibuat, Diproses, Siap diambil, Selesai).

## 6. Aturan POS (dari konsep A)

- Produk tanpa varian langsung masuk; produk dengan varian membuka panel modifier. Grup wajib menahan tombol Tambahkan.
- Baris identik digabung (qty+1). Qty minimum 1; hapus lewat tombol "Hapus item" terpisah.
- Diskon item dan order: persen atau nominal, divalidasi (≤100%, ≤ nilai dasar, >0). Total tidak boleh negatif. Diskon dicatat atas nama operator; izin dari server.
- Kosongkan pesanan butuh konfirmasi. Hold menyimpan draf; resume otomatis menahan pesanan aktif.
- Pembayaran tunai: nominal cepat (uang pas + pembulatan), keypad, kembalian/kurang jelas, tombol konfirmasi nonaktif bila uang kurang.
- QRIS/kartu hanya lunas setelah verifikasi gateway.
- Offline: banner di rail, tunai tetap jalan, order diberi tanda antre sinkron.
- Shortcut: `/` fokus pencarian (hanya saat tidak mengetik), Esc menutup panel.

## 7. Responsif

| Ukuran | Perilaku |
|---|---|
| 1440×900 | rail 68 + menu + rail pesanan 400 |
| 1280×800 | rail pesanan 370, pencarian menyempit |
| 1024×768 | rail pesanan 340, pencarian pindah ke atas kategori, label ikon tipe pesanan disembunyikan |
| 390×844 | app rail disembunyikan, grid 2 kolom, bar keranjang tetap di bawah, pesanan dan pembayaran sebagai sheet penuh |

## 8. Penerapan ke modul lain (arah, belum didesain)

Kitchen/barista 75/25 (antrean stasiun, nomor besar, timer), order management 70/30, inventory/recipe/purchasing/finance 80/20 (ledger + inspektor), owner overview 45/55 (editorial, bukan empat kartu KPI), CRM 55/45, promosi 65/35, QR self-order 30/70 (mobile-first, brand tenant), analytics 55/45, AI assistant 65/35, super admin 85/15. Setiap modul didesain satu per satu dan menunggu ACC.

## 9. Asumsi demo yang belum disetujui

- PBJT 10% dihitung dari (dasar + service); service 5% hanya dine-in; diskon item dihitung sebelum diskon order.
- Ilustrasi menu adalah gambar demo, bukan foto produk.
