# Panduan setup TENANT OS di VPS (pertama kali)

Panduan ini untuk memasang TENANT OS di VPS yang **sudah dipakai proyek lain**. Semua layanan TENANT OS
berjalan di Docker dengan nama proyek `tenant-os`; database dan Redis tidak membuka port ke luar, dan web hanya
mendengarkan di `127.0.0.1:<port>` di belakang reverse proxy (Nginx/Caddy) yang sudah Anda punya.

Perkiraan waktu: 30–45 menit (build pertama 5–10 menit).

---

## 0. Yang perlu disiapkan

| Kebutuhan | Keterangan |
|---|---|
| VPS | Ubuntu 22.04/24.04 (Debian juga bisa). Minimal **2 vCPU, 4 GB RAM, 20 GB disk kosong** untuk TENANT OS. RAM 2 GB bisa, asal ditambah swap (langkah 1). |
| Domain / subdomain | Mis. `pos.namacafe.com`. Buat **DNS A record** ke IP VPS. Tunggu sampai `ping pos.namacafe.com` menunjuk ke IP VPS. |
| Akses SSH | User dengan `sudo`. |
| Akses repo GitHub | Repo `timeless280602-star/cashier` privat: siapkan *deploy key* (langkah 2) atau token. |
| Reverse proxy | Nginx atau Caddy yang sudah berjalan di VPS (melayani HTTPS). Bila belum ada, pakai Caddy (langkah 5B). |

> Semua perintah di bawah dijalankan di VPS lewat SSH. Baris yang diawali `#` adalah komentar.

---

## 1. Pasang Docker (lewati bila sudah ada)

```bash
docker compose version || curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # lalu logout & login SSH lagi
docker compose version          # harus v2.x
```

RAM di bawah 4 GB? Tambah swap 4 GB supaya build tidak kehabisan memori:

```bash
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 2. Ambil kode

Buat deploy key (hanya-baca) supaya VPS bisa mengambil repo privat:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/tenant_os_deploy -N ""
cat ~/.ssh/tenant_os_deploy.pub
```

Salin isinya ke GitHub: repo **cashier → Settings → Deploy keys → Add deploy key** (jangan centang *write access*).

```bash
sudo mkdir -p /opt/tenant-os && sudo chown $USER /opt/tenant-os
GIT_SSH_COMMAND="ssh -i ~/.ssh/tenant_os_deploy" git clone git@github.com:timeless280602-star/cashier.git /opt/tenant-os
cd /opt/tenant-os
git config core.sshCommand "ssh -i ~/.ssh/tenant_os_deploy"
git checkout main     # setelah PR #1, #2, #3 di-merge ke main
```

Selama PR belum di-merge, pakai branch terakhir: `git checkout claude/project-thread-u6l5np` (berisi semua phase).

## 3. Buat file `.env` (rahasia dibuat otomatis)

Pilih port lokal yang belum dipakai proyek lain:

```bash
ss -ltn | grep -E ':(3100|3101|3200)\b' || echo "port kosong"
bash infra/scripts/init-env.sh
```

Skrip menanyakan domain, email super admin, dan port, lalu membuat `.env` (izin 600) dengan password acak.
**Catat password super admin yang ditampilkan.** Simpan juga salinan `.env` di tempat aman (password manager):
`MFA_ENCRYPTION_KEY` di dalamnya mengenkripsi MFA dan kunci payment gateway, dan **tidak boleh berubah** setelah dipakai.

## 4. Jalankan

```bash
docker compose up -d --build --wait
docker compose ps
```

Yang terjadi: Postgres & Redis menyala → `migrate` menjalankan migrasi database dan membuat akun super admin → `api`
dan `web` menyala. `--wait` selesai ketika semuanya sehat. Cek:

```bash
curl -s http://127.0.0.1:3100/api/v1/pos/ping     # ganti 3100 dengan port Anda → {"ok":true,...}
```

## 5. Pasang domain + HTTPS (reverse proxy)

HTTPS **wajib**: cookie login memakai `Secure`, dan printer USB/Bluetooth serta mode offline (service worker)
hanya bekerja di HTTPS.

### 5A. Nginx (yang sudah ada di VPS)

Buat `/etc/nginx/sites-available/tenant-os` (ganti domain dan port):

```nginx
server {
  listen 80;
  server_name pos.namacafe.com;

  client_max_body_size 10m;          # upload foto menu/logo sampai 8 MB

  location /api/v1/rt {               # layar dapur & meja real-time (WebSocket)
    proxy_pass http://127.0.0.1:3100;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 75s;
  }

  location / {
    proxy_pass http://127.0.0.1:3100;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/tenant-os /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d pos.namacafe.com     # sertifikat HTTPS gratis (Let's Encrypt)
```

### 5B. Caddy (bila belum punya reverse proxy)

```bash
sudo apt install -y caddy
sudo tee -a /etc/caddy/Caddyfile <<'EOF'
pos.namacafe.com {
  reverse_proxy 127.0.0.1:3100
}
EOF
sudo systemctl reload caddy
```

Caddy mengurus HTTPS dan WebSocket otomatis. Bila port 80/443 sudah dipakai Nginx proyek lain, pakai 5A.

### Firewall

```bash
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

Jangan buka port 3100/5432/6379 ke internet; TENANT OS tidak membutuhkannya.

## 6. Login pertama dan menyiapkan bisnis

1. Buka `https://pos.namacafe.com/login`, masuk dengan **super admin** dari langkah 3. Super admin mengelola
   platform (paket, status bisnis) di `/platform`. Aktifkan MFA di **Keamanan akun** dan ganti password.
2. Bisnis (cafe) dibuat dari `https://pos.namacafe.com/register` oleh owner-nya (bisa Anda sendiri untuk pilot).
   Setelah daftar, tutorial singkat muncul otomatis.
3. Urutan setup yang disarankan untuk owner:
   - **Pengaturan bisnis**: logo (warna tema bisa diambil dari logo), foto sampul menu QR, warna brand.
   - **Outlet**: alamat, jam buka, pajak (PBJT) dan service per outlet.
   - **Katalog**: kategori, menu, harga, foto, varian. **Resep & HPP** dan **Stok** bila ingin stok otomatis.
   - **Staf**: undang tim, pilih role, setiap kasir membuat PIN.
   - **Perangkat**: tambah perangkat kasir → buka `https://pos.namacafe.com/pos` di tablet/PC kasir → masukkan
     kode aktivasi. Pakai **Chrome atau Edge**. Di tablet, menu browser → *Install app / Add to Home screen*.
   - Di kasir: **Pengaturan → Printer & laci**: pilih USB/Serial/Bluetooth, lebar kertas, cetak otomatis, buka laci.
   - **Pengaturan bisnis → Pembayaran non-tunai**: tiap bisnis memasukkan kunci Midtrans/Xendit miliknya dan
     mendaftarkan URL webhook yang ditampilkan di halaman itu ke dashboard provider.
   - **Denah meja & QR self-order**: buat meja, cetak QR.

## 7. Backup otomatis (wajib sebelum dipakai jualan)

```bash
sudo mkdir -p /var/backups/tenant-os && sudo chown $USER /var/backups/tenant-os
bash infra/scripts/backup.sh            # coba sekali, harus tertulis "backup ok"
crontab -e
# tambahkan baris ini (setiap malam 02:30, simpan 14 hari):
30 2 * * * cd /opt/tenant-os && bash infra/scripts/backup.sh >> /var/log/tenant-os-backup.log 2>&1
```

Backup berisi database (`db-*.dump`) dan semua gambar upload (`media-*.tar.gz`). **Salin juga ke luar VPS**
(mis. `rclone` ke Google Drive/Cloudflare R2, atau `rsync` ke server lain); backup di disk yang sama ikut hilang bila
VPS rusak.

Memulihkan (aplikasi berhenti sebentar, database diganti isi backup):

```bash
bash infra/scripts/restore.sh /var/backups/tenant-os/db-YYYYMMDD-HHMMSS.dump /var/backups/tenant-os/media-YYYYMMDD-HHMMSS.tar.gz
```

Latih restore sekali di awal (misalnya di VPS percobaan) supaya yakin backup bisa dipakai.

## 8. Update ke versi baru

```bash
cd /opt/tenant-os
bash infra/scripts/backup.sh                 # selalu backup dulu
git pull
docker compose up -d --build --wait          # migrasi database berjalan otomatis
docker image prune -f                        # bersihkan image lama
```

Lakukan di luar jam ramai. Kasir yang sedang offline tetap menyimpan transaksi dan mengirimnya setelah aplikasi
kembali.

## 9. Memantau dan memecahkan masalah

```bash
docker compose ps                     # semua harus "healthy" / "running"
docker compose logs -f --tail=100 api # log API
docker compose logs --tail=100 web
docker compose logs migrate           # bila api tidak mau menyala: migrasi gagal?
```

| Gejala | Penyebab umum | Solusi |
|---|---|---|
| `port is already allocated` | Port web dipakai proyek lain | Ganti `TOS_WEB_PORT` di `.env`, sesuaikan reverse proxy, `docker compose up -d` |
| 502 Bad Gateway | Container belum sehat / port proxy salah | `docker compose ps`, cek port di config Nginx/Caddy |
| Login berhasil tapi langsung keluar | Bukan HTTPS, atau `WEB_ORIGIN` tidak sama persis dengan alamat di browser | Pakai `https://`, samakan `WEB_ORIGIN`, lalu `docker compose up -d` |
| Upload foto gagal (413) | `client_max_body_size` Nginx terlalu kecil | Set `10m` seperti contoh 5A |
| Layar dapur telat update | WebSocket tidak diteruskan | Tambah blok `location /api/v1/rt` (5A) |
| Printer tidak muncul di daftar | Bukan Chrome/Edge, bukan HTTPS, atau driver Windows mengunci printer USB | Pakai Chrome/Edge di HTTPS; di Windows pilih jalur Serial/Bluetooth atau "Dialog cetak browser" |
| Build gagal "killed" | RAM kurang | Tambah swap (langkah 1) |

### Uji beban (opsional, sekali setelah instal)

Skrip ini membuat bisnis uji sendiri (tidak menyentuh data asli), lalu menjalankan 12 kasir sekaligus selama 60 detik
dan mengecek tidak ada pesanan/pembayaran ganda. Jalankan sebelum outlet mulai jualan, bukan saat jam ramai.

```bash
cd /opt/tenant-os
docker run --rm --network host -v "$PWD/infra/scripts:/s:ro" node:22-alpine \
  node /s/loadtest.mjs --api http://127.0.0.1:3100/api/v1 --origin https://pos.domainanda.com --tills 12 --seconds 60
```

`--origin` harus sama persis dengan `WEB_ORIGIN`. Hasil akhirnya `RESULT: PASS` bila tidak ada error dan tidak ada
duplikat; tabel p50/p95 menunjukkan kecepatan tiap jenis permintaan. Bisnis "Load Test …" yang dibuat boleh
dinonaktifkan dari halaman Platform admin (akun super admin).

## 10. Daftar cek keamanan

- [ ] Akses hanya lewat HTTPS; firewall hanya membuka 22/80/443.
- [ ] `.env` izin 600, disalin ke password manager; `MFA_ENCRYPTION_KEY` tidak pernah diganti.
- [ ] Password super admin diganti dan MFA aktif; owner bisnis juga disarankan mengaktifkan MFA.
- [ ] Backup harian berjalan dan disalin ke luar VPS; restore pernah dicoba.
- [ ] `PAYMENT_ALLOW_MOCK=false` dan `SEED_DEMO=0` di produksi.
- [ ] Update OS rutin: `sudo apt update && sudo apt upgrade`.

Referensi teknis tambahan (variabel lingkungan, arsitektur): `docs/deployment.md`, `docs/architecture.md`.
