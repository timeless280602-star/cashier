'use client';
import { useQueryClient } from '@tanstack/react-query';
import type { TourKey } from '@tenant-os/contracts';
import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type Me } from '@/lib/api';

/**
 * Onboarding: a short guided tour that points at each part of the screen and says what it is for. Shown once per
 * person (finished or skipped is saved on the account); Ulangi tutorial in the account menu plays it again. Steps
 * whose target is not on screen (a menu the person's role cannot open) are left out, so every role gets its own tour.
 */
export interface TourStep {
  /** CSS selector of the element to point at; none = a card in the middle */
  target?: string;
  title: string;
  body: string;
}

const REPLAY = 'tos-tour-replay';
/** Plays a tour again (account menu, help buttons). */
export const replayTour = (key: TourKey) => window.dispatchEvent(new CustomEvent(REPLAY, { detail: key }));

/** Shows the tour when this person has not finished or skipped it yet; `ready` waits for the screen to settle. */
export function useTour(key: TourKey, me: Me | undefined, ready: boolean) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const seen = me?.user.preferences?.tours?.[key];
  const shown = useRef(false);
  useEffect(() => {
    if (!ready || !me || seen || shown.current) return;
    // automated browsers (tests) only get the tour when they ask for it
    if (navigator.webdriver && !localStorage.getItem('tos-tour-e2e')) return;
    shown.current = true;
    const t = setTimeout(() => setOpen(true), 600);
    return () => clearTimeout(t);
  }, [ready, me, seen]);
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent).detail === key && setOpen(true);
    window.addEventListener(REPLAY, on);
    return () => window.removeEventListener(REPLAY, on);
  }, [key]);
  const finish = useCallback(
    (status: 'done' | 'skipped') => {
      setOpen(false);
      api
        .patch('/auth/me/preferences', { tours: { [key]: status } })
        .then(() => qc.invalidateQueries({ queryKey: ['me'] }))
        .catch(() => undefined); // offline till: it shows again next time, harmless
    },
    [key, qc],
  );
  return { open, finish };
}

type Rect = { top: number; left: number; width: number; height: number };
const PAD = 6;
const CARD_W = 340;

export function Tour({ steps, onFinish }: { steps: TourStep[]; onFinish: (s: 'done' | 'skipped') => void }) {
  const [list] = useState(() => steps.filter((s) => !s.target || document.querySelector(s.target)));
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = list[i];
  const last = i === list.length - 1;

  const measure = useCallback(() => {
    const el = step?.target ? document.querySelector<HTMLElement>(step.target) : null;
    if (!el) return setRect(null);
    const r = el.getBoundingClientRect();
    setRect({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
  }, [step]);
  useLayoutEffect(() => {
    const el = step?.target ? document.querySelector<HTMLElement>(step.target) : null;
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
    next.current?.focus();
  }, [step, measure]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onFinish('skipped');
      else if (e.key === 'ArrowRight') setI((n) => Math.min(n + 1, list.length - 1));
      else if (e.key === 'ArrowLeft') setI((n) => Math.max(n - 1, 0));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [list.length, onFinish]);
  if (!step) return null;

  // the card goes beside the target where there is room: right, below, left, above; else centred
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(CARD_W, vw - 24);
  let pos: { top: number; left: number };
  if (!rect) pos = { top: vh / 2 - 120, left: vw / 2 - w / 2 };
  else if (rect.left + rect.width + w + 16 < vw) pos = { top: rect.top, left: rect.left + rect.width + 12 };
  else if (rect.top + rect.height + 220 < vh) pos = { top: rect.top + rect.height + 12, left: rect.left };
  else if (rect.left - w - 16 > 0) pos = { top: rect.top, left: rect.left - w - 12 };
  else pos = { top: Math.max(12, rect.top - 232), left: rect.left };
  pos = { top: Math.max(12, Math.min(pos.top, vh - 240)), left: Math.max(12, Math.min(pos.left, vw - w - 12)) };

  return createPortal(
    <div className="tos-tour" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body" data-testid="tour">
      {rect ? (
        <div aria-hidden className="tos-tour-hole" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
      ) : (
        <div aria-hidden className="tos-tour-dim" />
      )}
      <div className="tos-tour-card" style={{ top: pos.top, left: pos.left, width: w }}>
        <div className="tos-tour-head">
          <span className="tos-tour-n">{!step.target && i === 0 ? <Sparkles size={14} aria-hidden /> : null}{i + 1} / {list.length}</span>
          <button type="button" className="tos-tour-x" onClick={() => onFinish('skipped')} aria-label="Lewati tutorial"><X size={16} aria-hidden /></button>
        </div>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body" aria-live="polite">{step.body}</p>
        <div className="tos-tour-bar" aria-hidden>{list.map((_, k) => <i key={k} className={k <= i ? 'on' : undefined} />)}</div>
        <div className="tos-tour-foot">
          <button type="button" className="tos-tour-skip" onClick={() => onFinish('skipped')} data-testid="tour-skip">Lewati</button>
          <span style={{ flex: 1 }} />
          {i > 0 && <button type="button" className="tos-tour-back" onClick={() => setI(i - 1)} aria-label="Sebelumnya"><ArrowLeft size={16} aria-hidden /></button>}
          <button type="button" ref={next} className="tos-tour-next" onClick={() => (last ? onFinish('done') : setI(i + 1))} data-testid="tour-next">
            {last ? 'Mulai bekerja' : 'Lanjut'}{!last && <ArrowRight size={16} aria-hidden />}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const nav = (href: string) => `[data-tour="nav-${href}"]`;
export function appTourSteps(name: string): TourStep[] {
  return [
    { title: `Selamat datang, ${name.split(' ')[0]}!`, body: 'Tur singkat ini menunjukkan fungsi setiap menu. Kurang dari satu menit, dan bisa dilewati kapan saja (tombol Lewati atau Esc).' },
    { target: nav('/app'), title: 'Ringkasan', body: 'Penjualan hari ini, perbandingan dengan minggu lalu, dan hal yang perlu perhatian seperti stok menipis atau transaksi offline yang perlu ditinjau.' },
    { target: nav('/app/insight'), title: 'Analitik', body: 'Laporan mendalam: menu terlaris dan paling untung, jam ramai, performa outlet, promo, pelanggan, dan perkiraan penjualan. Bisa diekspor ke Excel atau PDF.' },
    { target: nav('/app/orders'), title: 'Pesanan', body: 'Semua pesanan dari kasir dan QR self-order: status bayar, dapur, refund, dan struk.' },
    { target: nav('/app/catalog'), title: 'Katalog', body: 'Menu, harga, foto, kategori, dan varian (ukuran, gula, topping). Perubahan langsung muncul di kasir.' },
    { target: nav('/app/recipes'), title: 'Resep & HPP', body: 'Bahan per menu, supaya stok berkurang otomatis dan modal (HPP) tiap menu terhitung.' },
    { target: nav('/app/stock'), title: 'Stok', body: 'Stok bahan per outlet, penyesuaian, opname, dan peringatan stok menipis.' },
    { target: nav('/app/customers'), title: 'Pelanggan & poin', body: 'Data member, tingkat member, poin loyalti, dan ulasan pelanggan.' },
    { target: nav('/app/promotions'), title: 'Promo & voucher', body: 'Diskon otomatis, happy hour, beli X gratis Y, dan kode voucher.' },
    { target: nav('/app/purchasing'), title: 'Pembelian', body: 'Pemasok, pesanan pembelian, penerimaan barang, dan tagihan yang harus dibayar.' },
    { target: nav('/app/finance'), title: 'Keuangan', body: 'Jurnal otomatis dari penjualan dan pembelian, kas & bank, sesi laci kasir, laba rugi, neraca, dan arus kas.' },
    { target: nav('/app/outlets'), title: 'Outlet', body: 'Cabang usaha Anda, jam buka, dan pengaturan pajak & service per outlet.' },
    { target: nav('/app/floor'), title: 'Denah meja & QR', body: 'Atur meja, cetak QR untuk pesan sendiri dari meja, dan stasiun dapur.' },
    { target: nav('/app/devices'), title: 'Perangkat', body: 'Pasang tablet kasir atau layar dapur dengan kode aktivasi. Kasir masuk dengan PIN di perangkat itu.' },
    { target: nav('/app/staff'), title: 'Staf & izin', body: 'Undang tim, atur role dan apa saja yang boleh mereka lakukan, termasuk PIN untuk kasir.' },
    { target: nav('/app/settings'), title: 'Pengaturan bisnis', body: 'Nama, logo, foto sampul menu QR, dan warna bisnis. Warna bisa diambil langsung dari logo Anda.' },
    { target: '[data-tour="search"]', title: 'Cari cepat', body: 'Ketik nama halaman untuk langsung pindah. Pintasan: Ctrl/⌘ + K.' },
    { target: '[data-tour="notifications"]', title: 'Notifikasi', body: 'Stok menipis, bahan hampir kedaluwarsa, PO menunggu persetujuan, tagihan jatuh tempo, refund, selisih laci, dan ringkasan harian. Jenisnya bisa diatur lewat ikon roda gigi.' },
    { target: '[data-tour="account"]', title: 'Tampilan & tutorial', body: 'Ubah warna aksen (bebas RGB), ukuran tulisan, dan mode gelap untuk akun Anda sendiri. Tur ini juga bisa diulang dari sini.' },
    { title: 'Siap!', body: 'Mulai dengan menambahkan menu di Katalog dan memasang perangkat kasir. Data contoh bisa langsung dicoba.' },
  ];
}
export function posTourSteps(name: string): TourStep[] {
  return [
    { title: `Halo, ${name.split(' ')[0]}!`, body: 'Ini layar kasir. Tur singkat menunjukkan bagian-bagiannya. Bisa dilewati kapan saja.' },
    { target: '[data-tour="pos-menu"]', title: 'Daftar menu', body: 'Ketuk menu untuk menambah ke pesanan. Menu dengan varian membuka pilihan dulu. Pakai pencarian atau kategori di atas.' },
    { target: '[data-tour="pos-cart"]', title: 'Pesanan', body: 'Pilih tipe pesanan (dine-in, takeaway, …), ubah jumlah, catatan, diskon, member, dan voucher di sini.' },
    { target: '[data-tour="pos-pay"]', title: 'Bayar', body: 'Tunai, QRIS, kartu, atau bagi pembayaran. Saat internet putus, pembayaran tunai tetap bisa dan tersinkron otomatis nanti.' },
    { target: '[data-tour="pos-nav-orders"]', title: 'Pesanan berjalan', body: 'Lihat pesanan yang belum selesai, status dapur, cetak ulang struk, refund.' },
    { target: '[data-tour="pos-drawer"]', title: 'Laci kas', body: 'Opsional: buka sesi dengan modal awal, catat uang keluar/masuk, dan hitung laci di akhir hari.' },
    { target: '[data-tour="pos-printer"]', title: 'Printer & tampilan', body: 'Sambungkan printer struk (USB, Serial, Bluetooth), atur cetak otomatis, dan ubah tampilan Anda.' },
    { target: '[data-tour="pos-lock"]', title: 'Kunci', body: 'Kunci layar saat meninggalkan kasir. Kasir berikutnya masuk dengan PIN-nya sendiri.' },
    { title: 'Selamat bertugas!', body: 'Tur bisa diulang dari menu Printer & tampilan.' },
  ];
}
