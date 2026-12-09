'use client';
import { useQuery } from '@tanstack/react-query';
import { OFFLINE_FLAG_HELP, OFFLINE_FLAG_LABEL } from '@tenant-os/contracts';
import { AlertTriangle, Check, CloudOff, Printer, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { dismiss, entries, flush, useSync, type OutboxEntry } from '@/lib/offline/outbox';
import { orderNo, rp } from '@/lib/sales';
import { usePos } from './context';
import { Modal, PrintSlip } from './dialogs';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const time = (ms: number | string) => new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
const day = (ms: number | string) => new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });

/**
 * Phase 8: what the till sold offline and where each sale stands: waiting, recorded on the server (with its order
 * number and anything flagged for review), or refused (a manager deals with it: money back, or sold again online).
 */
export function SyncModal() {
  const x = usePos();
  const sync = useSync();
  const list = useQuery({ queryKey: ['pos-outbox', sync.pending, sync.rejected, sync.lastSyncAt, sync.syncing], queryFn: entries, networkMode: 'always' });
  const [print, setPrint] = useState<OutboxEntry | null>(null);
  const canDismiss = x.operator.permissions.includes('sales.review');
  useEffect(() => {
    if (!print) return;
    const t = setTimeout(() => {
      window.print();
      setPrint(null);
    }, 50);
    return () => clearTimeout(t);
  }, [print]);

  const items = [...(list.data ?? [])].reverse();
  return (
    <Modal
      wide
      title="Transaksi offline"
      onClose={() => x.setModal(null)}
      foot={
        <>
          <span className="muted" style={{ fontSize: 13 }}>
            {sync.lastSyncAt ? `Terakhir tersinkron ${time(sync.lastSyncAt)}` : 'Belum pernah tersinkron dari kasir ini'}
            {sync.lastError && sync.pending ? ` · ${sync.lastError}` : ''}
          </span>
          <span style={{ flex: 1 }} />
          <button className="btn pri" disabled={!x.online || sync.syncing || !sync.pending} onClick={() => void flush(true)} data-testid="sync-now">
            <RefreshCw size={16} {...IC} className={sync.syncing ? 'spin' : undefined} />
            {sync.syncing ? 'Mengirim…' : 'Sinkron sekarang'}
          </button>
        </>
      }
    >
      <div className="syncp">
        <div className="syncp-sum" role="status">
          <div><b className="num">{sync.pending}</b><small>menunggu dikirim</small></div>
          <div className={sync.rejected ? 'bad' : undefined}><b className="num">{sync.rejected}</b><small>ditolak server</small></div>
          <div><b className="num">{items.filter((e) => e.status === 'synced').length}</b><small>tercatat (24 jam)</small></div>
        </div>
        {!x.online && (
          <p className="notice">
            <CloudOff size={18} {...IC} />
            <span>
              Offline. Transaksi aman tersimpan di perangkat ini dan terkirim otomatis begitu server bisa dihubungi. Jangan hapus data browser atau ganti perangkat sebelum semuanya terkirim.
              {x.menu.cached && x.menu.savedAt ? ` Harga dari salinan menu pukul ${time(x.menu.savedAt)}.` : ''}
            </span>
          </p>
        )}
        {sync.deviceRefused && (
          <p className="err" role="alert">
            <AlertTriangle size={14} {...IC} />
            Server menolak perangkat ini (dicabut atau diaktifkan ulang). Transaksi tetap tersimpan; minta manager mengaktifkan kasir ini lagi.
          </p>
        )}
        {items.length === 0 ? (
          <div className="empty"><Check size={32} {...IC} /><b>Tidak ada transaksi offline</b><span>Semua penjualan kasir ini sudah tercatat di server.</span></div>
        ) : (
          <ul className="syncp-list" data-testid="sync-list">
            {items.map((e) => (
              <li key={e.clientRef} className={`syncp-row s-${e.status}`} data-testid={`sync-row-${e.localRef}`}>
                <div className="syncp-main">
                  <b className="num">{e.localRef}</b>
                  <span className="muted">{day(e.createdAt)} {time(e.createdAt)} · {e.receipt.items.reduce((a, i) => a + i.qty, 0)} item · {e.receipt.offline?.operator}</span>
                </div>
                <span className="num syncp-total">{rp(e.receipt.total)}</span>
                <div className="syncp-state">
                  {e.status === 'pending' && <span className="badge b-warn b-sq"><i />Menunggu{e.attempts ? ` · ${e.attempts}× dicoba` : ''}</span>}
                  {e.status === 'synced' && e.result && <span className="badge b-ok b-sq"><i />Tercatat {orderNo(e.result.number)}</span>}
                  {e.status === 'rejected' && <span className="badge b-bad b-sq"><i />Ditolak</span>}
                </div>
                <div className="syncp-acts">
                  <button className="btn sm" onClick={() => setPrint(e)} aria-label={`Cetak ulang struk ${e.localRef}`}><Printer size={14} {...IC} />Struk</button>
                  {e.status === 'rejected' && canDismiss && (
                    <button
                      className="btn sm"
                      onClick={async () => {
                        await dismiss(e.clientRef);
                        toast.success(`${e.localRef} ditandai sudah ditangani`);
                        void list.refetch();
                      }}
                    >
                      <Trash2 size={14} {...IC} />Sudah ditangani
                    </button>
                  )}
                </div>
                {e.status === 'rejected' && e.lastError && (
                  <p className="syncp-why">
                    {e.lastError.message}
                    {canDismiss ? ' Kembalikan uang pelanggan atau catat ulang penjualannya saat online, lalu tandai sudah ditangani.' : ' Minta manager menanganinya.'}
                  </p>
                )}
                {e.status === 'synced' && e.result?.flags.length ? (
                  <p className="syncp-why flag">
                    Ditandai untuk ditinjau manager: {e.result.flags.map((f) => OFFLINE_FLAG_LABEL[f]).join(', ')}.{' '}
                    <span className="muted">{OFFLINE_FLAG_HELP[e.result.flags[0]!]}</span>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {print &&
        createPortal(
          <PrintSlip
            order={print.status === 'synced' && print.result ? { ...print.receipt, number: print.result.number, code: print.result.code, offline: { ref: print.localRef } } : print.receipt}
            kind="receipt"
            tenant={x.dev.tenant.name}
            cashier={print.receipt.offline?.operator ?? x.operator.name}
          />,
          document.body,
        )}
    </Modal>
  );
}
