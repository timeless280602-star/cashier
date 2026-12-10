import { useEffect, useState } from 'react';
import type { OrderDetail } from './sales';

export type StationKind = 'kitchen' | 'bar' | 'pastry' | 'other';
export const STATION_KIND_LABEL: Record<StationKind, string> = { kitchen: 'Dapur', bar: 'Bar', pastry: 'Pastry', other: 'Lainnya' };

export interface Station {
  id: string;
  outletId: string;
  name: string;
  kind: StationKind;
  isDefault: boolean;
  sortOrder: number;
  status: 'active' | 'archived';
  categoryIds: string[];
}

export type ItemStatus = 'pending' | 'preparing' | 'ready' | 'cancelled';
export interface KdsItem {
  id: string;
  name: string;
  qty: number;
  modifiers: { groupName: string; name: string; priceDelta: number }[];
  note: string | null;
  status: ItemStatus;
  stationId: string | null;
  startedAt: string | null;
  readyAt: string | null;
}
export interface KdsTicket {
  orderId: string;
  number: number;
  code: string;
  type: 'dine_in' | 'takeaway' | 'delivery' | 'pickup';
  tableLabel: string | null;
  customerName: string | null;
  note: string | null;
  sentAt: string;
  fulfillmentStatus: 'pending' | 'preparing' | 'ready';
  paymentStatus: string;
  items: KdsItem[];
}
export interface KdsBoard {
  stations: { id: string; name: string; kind: StationKind; isDefault: boolean }[];
  active: KdsTicket[];
  recall: KdsTicket[];
}

export type TableShape = 'square' | 'round' | 'rect';
export interface FloorTable {
  id: string;
  label: string;
  seats: number;
  shape: TableShape;
  x: number;
  y: number;
  w: number;
  h: number;
  session: null | { id: string; guestCount: number; openedAt: string; orders: number; total: number; due: number; ready: boolean };
  reservation: null | { id: string; customerName: string; partySize: number; startsAt: string };
  /** guests who ordered from this table's QR and still have to pay at the counter */
  selfOrdersWaiting?: number;
}
export interface FloorArea {
  id: string;
  name: string;
  sortOrder: number;
  tables: FloorTable[];
}
export interface TableSession {
  id: string;
  table: { id: string; label: string; seats: number };
  outletId: string;
  guestCount: number;
  note: string | null;
  openedAt: string;
  closedAt: string | null;
  orders: (OrderDetail & { tableSessionId: string | null; items: (OrderDetail['items'][number] & { status: ItemStatus; stationId: string | null })[] })[];
  bill: { total: number; paid: number; due: number; unpaidOrders: number };
}

export type ReservationStatus = 'booked' | 'seated' | 'cancelled' | 'no_show' | 'completed';
export interface Reservation {
  id: string;
  outletId: string;
  tableId: string | null;
  tableLabel: string | null;
  customerName: string;
  phone: string | null;
  partySize: number;
  startsAt: string;
  endsAt: string;
  durationMin: number;
  status: ReservationStatus;
  note: string | null;
  sessionId: string | null;
}
export const RESERVATION_LABEL: Record<ReservationStatus, [string, 'neutral' | 'success' | 'warning' | 'danger' | 'info']> = {
  booked: ['Dipesan', 'info'],
  seated: ['Sudah duduk', 'success'],
  completed: ['Selesai', 'neutral'],
  cancelled: ['Dibatalkan', 'neutral'],
  no_show: ['Tidak datang', 'danger'],
};

/** mm:ss (or h:mm:ss) since a moment, for ticket and table timers */
export function elapsed(from: string | Date, now: number) {
  const s = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
export const minutesSince = (from: string | Date, now: number) => Math.max(0, (now - new Date(from).getTime()) / 60_000);
export const hhmm = (d: string | Date) => new Date(d).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

/** a ticking clock for timers; one re-render per `ms` */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
