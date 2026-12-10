'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Printer, QrCode, RefreshCw, Settings2, Store } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import { OutletSelect, useOutletChoice } from '@/components/outlet-select';
import { SalesSettingsDialog } from '@/components/sales-settings-dialog';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import './print.css';

interface Point {
  id: string;
  url: string;
  createdAt: string;
}
interface Points {
  outlet: { id: string; name: string };
  enabled: boolean;
  counter: Point | null;
  tables: { id: string; label: string; seats: number; area: string; point: Point | null }[];
}
type Slot = { key: string; tableId: string | null; title: string; sub: string; point: Point | null };

const qrOf = (url: string) => QRCode.toDataURL(url, { margin: 1, width: 480, errorCorrectionLevel: 'M', color: { dark: '#202622', light: '#ffffff' } });

/**
 * One QR per table (orders arrive tagged with the table) and one counter QR for walk-ins.
 * Replacing a QR revokes the old one, so a photographed or stolen code stops working.
 */
export default function SelfOrderPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { outletId, setOutletId, outlets } = useOutletChoice(me.data);
  const manage = can(me.data, 'floor.manage');
  const q = useQuery({ queryKey: ['so-points', outletId], queryFn: () => api.get<Points>(`/self-order/points?outletId=${outletId}`), enabled: !!outletId && manage });
  const [settings, setSettings] = useState(false);
  const [rotate, setRotate] = useState<Slot | null>(null);
  const [printing, setPrinting] = useState<Slot[] | null>(null);
  const [qrs, setQrs] = useState<Record<string, string>>({});

  const d = q.data;
  const slots: Slot[] = d
    ? [
        { key: 'counter', tableId: null, title: 'Konter', sub: 'Antrean & bawa pulang', point: d.counter },
        ...d.tables.map((t) => ({ key: t.id, tableId: t.id, title: `Meja ${t.label}`, sub: `${t.area} · ${t.seats} kursi`, point: t.point })),
      ]
    : [];
  useEffect(() => {
    let live = true;
    (async () => {
      const out: Record<string, string> = {};
      for (const s of slots) if (s.point) out[s.point.id] = await qrOf(s.point.url);
      if (live) setQrs(out);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  // the sheet stays mounted until the browser says printing is over (it is hidden on screen anyway)
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(null);
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 150);
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', done);
    };
  }, [printing]);

  const issue = useMutation({
    mutationFn: (s: Slot) => api.post<Point>('/self-order/points', { outletId, tableId: s.tableId }),
    onSuccess: (_p, s) => {
      toast.success(s.point ? `QR ${s.title} diganti. Cetak ulang dan pasang yang baru.` : `QR ${s.title} dibuat`);
      setRotate(null);
      qc.invalidateQueries({ queryKey: ['so-points', outletId] });
    },
    onError: (e) => toast.error(e.message),
  });

  if (!manage) return <><PageHeader title="QR self-order" /><Card><EmptyState title="Tidak ada akses" body="Butuh izin “Kelola stasiun dapur, area, meja, dan denah”." /></Card></>;
  const ready = slots.filter((s) => s.point);
  const tenant = me.data?.tenant?.name ?? '';
  return (
    <>
      <PageHeader
        title="QR self-order"
        description="Tamu memindai QR di meja, memesan dari HP, lalu membayar di kasir dengan kode pesanannya."
        actions={
          <>
            <OutletSelect value={outletId} onChange={setOutletId} outlets={outlets} />
            {can(me.data, 'sales.settings') && <Button onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" />Pengaturan</Button>}
            <Button variant="primary" disabled={!ready.length} onClick={() => setPrinting(ready)}><Printer className="h-4 w-4" />Cetak semua QR</Button>
          </>
        }
      />
      {q.isLoading || !d ? (
        q.error ? <Card><ErrorState message={q.error.message} onRetry={() => q.refetch()} /></Card> : <Skeleton className="h-96 w-full" />
      ) : (
        <>
          {!d.enabled && (
            <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 border-warning/50 bg-warning-bg p-4 text-warning-text">
              <span className="text-sm"><b>Self-order belum aktif di {d.outlet.name}.</b> QR bisa disiapkan dulu; tamu baru bisa memesan setelah diaktifkan.</span>
              {can(me.data, 'sales.settings') && <Button size="sm" onClick={() => setSettings(true)}>Aktifkan</Button>}
            </Card>
          )}
          {!d.tables.length && (
            <p className="mb-4 text-sm text-muted">Belum ada meja di outlet ini. Tambahkan di <a className="font-semibold text-info-text underline" href="/app/floor">Denah meja</a> untuk QR per meja; QR konter bisa langsung dipakai.</p>
          )}
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
            {slots.map((s) => (
              <Card key={s.key} className="flex flex-col overflow-hidden">
                <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
                  <div>
                    <p className="font-display text-lg font-bold leading-tight">{s.title}</p>
                    <p className="text-xs text-muted">{s.sub}</p>
                  </div>
                  {s.point ? <Badge tone="success">Aktif</Badge> : <Badge>Belum ada</Badge>}
                </div>
                <div className="grid flex-1 place-items-center bg-surface-2/60 p-4">
                  {s.point && qrs[s.point.id] ? (
                    <img src={qrs[s.point.id]} alt={`QR pesan ${s.title}`} className="h-40 w-40 rounded-md bg-white p-2" style={{ imageRendering: 'pixelated' }} />
                  ) : (
                    <div className="grid h-40 w-40 place-items-center rounded-md border border-dashed border-border text-muted">
                      {s.key === 'counter' ? <Store className="h-8 w-8" aria-hidden /> : <QrCode className="h-8 w-8" aria-hidden />}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 border-t border-border px-3 py-3">
                  {s.point ? (
                    <>
                      <Button size="sm" onClick={() => setPrinting([s])}><Printer className="h-4 w-4" />Cetak</Button>
                      <Button size="sm" variant="ghost" className="px-2" title="Salin tautan" aria-label={`Salin tautan ${s.title}`} onClick={() => navigator.clipboard.writeText(s.point!.url).then(() => toast.success('Tautan disalin'))}><Copy className="h-4 w-4" /></Button>
                      <a className="inline-flex h-9 items-center rounded-md px-2 text-muted hover:bg-surface-2 hover:text-text" title="Buka menu tamu" href={s.point.url} target="_blank" rel="noreferrer" aria-label={`Buka menu ${s.title}`}><ExternalLink className="h-4 w-4" /></a>
                      <Button size="sm" variant="ghost" className="ml-auto px-2" title="Ganti QR" aria-label={`Ganti QR ${s.title}`} onClick={() => setRotate(s)}><RefreshCw className="h-4 w-4" /></Button>
                    </>
                  ) : (
                    <Button size="sm" variant="primary" loading={issue.isPending && issue.variables?.key === s.key} onClick={() => issue.mutate(s)}><QrCode className="h-4 w-4" />Buat QR</Button>
                  )}
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
      <ConfirmDialog
        open={!!rotate}
        onOpenChange={(o) => !o && setRotate(null)}
        title={`Ganti QR ${rotate?.title ?? ''}?`}
        body="QR lama langsung berhenti bekerja, termasuk yang sudah tercetak atau difoto orang. Pesanan yang sudah masuk tidak terpengaruh."
        confirmLabel="Ganti QR"
        loading={issue.isPending}
        onConfirm={() => rotate && issue.mutate(rotate)}
      />
      {settings && d && <SalesSettingsDialog outlet={d.outlet} onClose={() => { setSettings(false); qc.invalidateQueries({ queryKey: ['so-points'] }); }} />}
      {printing &&
        createPortal(
          <div className="qr-print">
            {printing.map((s) => (
              <div className="qc" key={s.key}>
                <span className="qb">{tenant}<span>{d?.outlet.name}</span></span>
                <span className="ql">{s.title}</span>
                {s.point && qrs[s.point.id] && <img src={qrs[s.point.id]} alt="" />}
                <span className="qt">Scan untuk pesan · bayar di kasir</span>
                <span className="qs">Arahkan kamera HP ke kode ini</span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
