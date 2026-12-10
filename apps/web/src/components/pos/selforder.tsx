'use client';
import { useQuery } from '@tanstack/react-query';
import { Camera, QrCode, ScanLine, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useNow } from '@/lib/operations';
import { ORDER_TYPE_LABEL, rp, type OrderDetail } from '@/lib/sales';
import { usePos } from './context';
import { Modal, OrderInspector } from './dialogs';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;

export interface QueueItem {
  id: string;
  code: string;
  number: number;
  type: 'dine_in' | 'takeaway';
  tableLabel: string | null;
  customerName: string | null;
  customerPhone: string | null;
  total: number;
  sentToKitchenAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  itemSummary: string;
}
export interface Queue {
  serverTime: string;
  items: QueueItem[];
}

/** Self-orders waiting at the counter. `skew` corrects the tablet clock against the server's. */
export function useSelfOrderQueue(enabled = true) {
  const q = useQuery({
    queryKey: ['pos-selforders'],
    queryFn: async () => {
      const t0 = Date.now();
      const r = await api.get<Queue>('/pos/self-orders');
      return { ...r, skew: new Date(r.serverTime).getTime() - (t0 + Date.now()) / 2 };
    },
    refetchInterval: 20_000,
    enabled,
  });
  return q;
}

/** The 6-character order code inside whatever was typed or scanned (a bare code, "TOS:CODE", or a URL ending in it). */
export function extractCode(raw: string): string | null {
  const m = raw.trim().toUpperCase().match(/([A-Z0-9]{6})\s*$/);
  return m ? m[1]! : null;
}

/** Short two-note chime, generated (no audio file). Browsers allow it after the cashier has touched the screen. */
export function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const g = ctx.createGain();
    g.connect(ctx.destination);
    g.gain.value = 0.0001;
    const t = ctx.currentTime;
    [880, 1318.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      o.connect(g);
      o.start(t + i * 0.16);
      o.stop(t + i * 0.16 + 0.22);
    });
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    setTimeout(() => void ctx.close(), 800);
  } catch {
    /* sound is a nicety */
  }
}

/**
 * USB/Bluetooth barcode scanners type like a very fast keyboard and end with Enter. When nobody is
 * typing in a field, six code characters arriving < 50 ms apart followed by Enter count as a scan.
 */
export function useScanWedge(enabled: boolean, onCode: (code: string) => void) {
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    if (!enabled) return;
    let buf = '';
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const now = performance.now();
      if (now - last > 50) buf = '';
      last = now;
      if (e.key === 'Enter') {
        const code = buf.length >= 6 ? extractCode(buf) : null;
        buf = '';
        if (code) {
          e.preventDefault();
          cb.current(code);
        }
        return;
      }
      if (e.key.length === 1) buf = (buf + e.key).slice(-80);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled]);
}

const left = (expiresAt: string | null, now: number) => (expiresAt ? Math.max(0, new Date(expiresAt).getTime() - now) : null);
const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'baru saja' : `${m} mnt lalu`;
};

/** Counter screen for QR orders: type or scan the guest's code, or pick from the queue. */
export function SelfOrderModal({ code: initial }: { code?: string }) {
  const x = usePos();
  const q = useSelfOrderQueue();
  const now = useNow(1000) + (q.data?.skew ?? 0);
  const [term, setTerm] = useState(initial ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState(false);

  const lookup = async (raw: string) => {
    const code = extractCode(raw);
    setErr('');
    if (!code) return setErr('Kode pesanan terdiri dari 6 huruf/angka.');
    setBusy(true);
    try {
      const o = await api.get<OrderDetail>(`/pos/orders/by-code/${code}`);
      setTerm('');
      setOpen(o.id);
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 404 ? `Kode ${code} tidak ditemukan di outlet ini.` : e instanceof Error ? e.message : 'Gagal mencari');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (initial) void lookup(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useScanWedge(!open, (c) => void lookup(c));

  if (open) return <OrderInspector id={open} onBack={() => { setOpen(null); void q.refetch(); }} />;
  const items = q.data?.items ?? [];
  return (
    <Modal wide title="Self-order · bayar di kasir" onClose={() => x.setModal(null)}>
      <form className="soq-find" onSubmit={(e) => { e.preventDefault(); void lookup(term); }}>
        <label className="search">
          <Search size={18} {...IC} />
          <input
            className="field soq-code"
            data-af
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-label="Kode pesanan"
            placeholder="Ketik atau scan kode pesanan"
            value={term}
            onChange={(e) => setTerm(e.target.value.toUpperCase().slice(0, 64))}
          />
        </label>
        <button className="btn dark" type="submit" disabled={busy}>Cari</button>
        <CameraButton active={camera} onToggle={() => setCamera((c) => !c)} />
      </form>
      {camera && <CameraScan onCode={(c) => { setCamera(false); void lookup(c); }} onClose={() => setCamera(false)} />}
      {err && <div className="err soq-err" role="alert">{err}</div>}
      <div className="soq-hint muted"><ScanLine size={14} {...IC} />Scanner USB bisa langsung dipakai di layar kasir: arahkan ke QR di HP pelanggan.</div>
      {q.isLoading ? (
        <div className="empty">Memuat…</div>
      ) : !items.length ? (
        <div className="empty"><QrCode size={32} {...IC} /><span>Belum ada pesanan QR yang menunggu bayar.</span></div>
      ) : (
        <ul className="soq" aria-label="Antrean self-order">
          {items.map((o) => {
            const ms = left(o.expiresAt, now);
            const tone = ms === null ? 'b-info' : ms < 3 * 60_000 ? 'b-bad' : ms < 6 * 60_000 ? 'b-warn' : 'b-neu';
            return (
              <li key={o.id}>
                <button className="soq-row" onClick={() => setOpen(o.id)} aria-label={`Buka pesanan ${o.code} atas nama ${o.customerName ?? 'tamu'}`}>
                  <span className="soq-c num">{o.code}</span>
                  <span className="soq-who">
                    <b>{o.customerName ?? 'Tamu'}</b>
                    <small>{o.tableLabel ? `Meja ${o.tableLabel}` : ORDER_TYPE_LABEL[o.type]} · {ago(o.createdAt, now)}{o.customerPhone ? ` · ${o.customerPhone}` : ''}</small>
                    <small className="soq-items">{o.itemSummary}</small>
                  </span>
                  <span className={`badge ${tone}`}>{ms === null ? (o.sentToKitchenAt ? 'Sudah di dapur' : 'Menunggu') : ms > 0 ? <>Sisa <span className="num">{mmss(ms)}</span></> : 'Kedaluwarsa'}</span>
                  <span className="soq-t num h">{rp(o.total)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
const hasDetector = () => typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;

function CameraButton({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(hasDetector()), []);
  if (!ok) return null;
  return (
    <button className="btn" type="button" aria-pressed={active} onClick={onToggle}>
      <Camera size={16} {...IC} />Kamera
    </button>
  );
}

/** Reads the QR on the guest's phone with the tablet camera (BarcodeDetector, Chrome/Android/Edge). */
function CameraScan({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState('Arahkan kamera ke QR di HP pelanggan');
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let stopped = false;
    (async () => {
      try {
        const det = new (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector({ formats: ['qr_code', 'code_128'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        timer = setInterval(async () => {
          if (!video.current || video.current.readyState < 2) return;
          const hits = await det.detect(video.current).catch(() => []);
          const code = hits.map((h) => extractCode(h.rawValue)).find(Boolean);
          if (code) onCode(code);
        }, 250);
      } catch {
        setMsg('Kamera tidak bisa dibuka. Izinkan akses kamera atau ketik kodenya.');
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="soq-cam">
      <video ref={video} muted playsInline />
      <div className="soq-cam-bar"><span>{msg}</span><button className="iconbtn" aria-label="Tutup kamera" onClick={onClose}><X size={16} {...IC} /></button></div>
    </div>
  );
}
