# Laporan Phase 1 — Foundation, Database, Auth, Tenant & Outlet

Tanggal: 2026-12-08 · Branch: `phase-1-foundation` · Status: **menunggu review & persetujuan**. Belum ada deploy ke VPS.

## Selesai (dengan bukti tes)

| Area | Isi |
|---|---|
| Monorepo | pnpm workspace + Turborepo: `apps/api` (NestJS), `apps/web` (Next.js 15), `packages/db` (Prisma), `packages/contracts` (zod + permission) |
| Database | PostgreSQL 16, 3 role DB (`tos_owner` migrasi, `tos_app` NOBYPASSRLS, `tos_system` khusus auth/platform), RLS + FORCE di semua tabel tenant, FK komposit `(tenant_id, id)` |
| Auth | Register (tenant + outlet pertama + owner), login email/password (argon2id), sesi opaque httpOnly (hanya hash disimpan), logout, MFA TOTP (secret terenkripsi AES-256-GCM, anti-replay), rate limit Redis, cek Origin (CSRF) |
| Tenant & outlet | Profil tenant, CRUD outlet, arsip/restore, kuota per paket (starter/growth/enterprise) |
| Staf & RBAC | 9 template role, role kustom, undangan via token (preview + accept), edit member, akses per-outlet, PIN kasir, guard eskalasi hak akses (tidak bisa memberi izin yang tidak dimiliki, owner terakhir dilindungi) |
| Perangkat POS | Kode aktivasi perangkat, cookie perangkat, login PIN (sesi hanya `pos.access`/`kds.access` dan terkunci ke outlet perangkat) |
| Audit log | Ditulis dalam transaksi yang sama dengan perubahan, halaman audit dengan filter |
| Platform admin | Daftar tenant, suspend/aktifkan, ganti paket |
| Web | Shell aplikasi (sidebar, ⌘K, mode gelap/terang, switch tenant), semua halaman di atas, layar POS (aktivasi, pilih staf, PIN pad) |
| Infra | Dockerfile multi-target, `docker-compose.yml` (proyek `tenant-os`, hanya web yang dipublish di `127.0.0.1:3100`, port bisa diubah lewat `TOS_WEB_PORT`), CI GitHub Actions |
| Dokumentasi | `README.md`, `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`, `docs/openapi.json` (38 path) |

## Belum dikerjakan / di luar Phase 1
- Payment gateway: menunggu provider dari bara (adapter dibuat di fase transaksi).
- AI assistant: di-skip sesuai keputusan.
- Reset password via email dan verifikasi email: butuh provider email (SMTP) dulu.
- Deploy ke VPS: **belum**, menunggu persetujuan eksplisit.

## Migrasi
- `20261206000000_init`: semua tabel Phase 1.
- `20261206000100_rls_and_grants`: fungsi `app_current_tenant()`, CHECK constraint, kebijakan RLS, grant per role.

## Hasil pengujian aktual
- `packages/contracts`: 6 tes lulus.
- `apps/api`: 50 tes lulus (auth, isolasi tenant/RLS, RBAC & eskalasi, perangkat & PIN, kripto), dijalankan terhadap PostgreSQL + Redis sungguhan.
- E2E Playwright (`apps/web/e2e/phase1.spec.ts`): 1 skenario penuh lulus, baik di dev lokal maupun terhadap container `docker compose up` di `:3100` (register → outlet → undang staf → terima undangan → aktivasi perangkat → login PIN → audit log).
- `pnpm build` dan `pnpm typecheck` di root: lulus.

## Screenshot
`01-register`, `02-overview`, `03-outlets`, `04-invite-dialog`, `05-invite-accept`, `06-device-code`, `07-pos-staff-picker`, `08-pos-signed-in`, `09-audit-log`, `10-staff-light` (diambil dari aplikasi yang berjalan, dilampirkan di thread proyek).

## Bug & catatan
- Tidak ada bug terbuka yang diketahui.
- Build Docker di sandbox memerlukan CA proxy sementara; Dockerfile di repo bersih dan tidak bergantung pada itu.
- Backup DB masih manual (`pg_dump`, lihat `docs/database.md`); otomatisasi menyusul saat deploy.

## Preview Phase 2 — Katalog & Inventori
Kategori & produk, varian/modifier, harga per outlet, bahan baku + resep (BOM), ledger stok (stok masuk, penyesuaian, transfer antar outlet), supplier, dan paket `domain` bersama untuk kalkulasi harga/pajak/stok.
