'use client';
/**
 * Phase 8: thermal printers straight from the browser (no driver, no print dialog).
 * USB (WebUSB), Serial/virtual COM (Web Serial) and Bluetooth LE (Web Bluetooth) need Chrome or Edge over HTTPS.
 * "Browser" keeps the old path: the system print dialog with the CSS slip. Settings live on this till only.
 *
 * Network (LAN) printers on port 9100 cannot be reached from a web page; they need the browser transport (a
 * driver on the till) or a small local bridge later.
 */
import { drawerKickBytes, encodeEscPos, type SlipLine } from '@tenant-os/domain';
import { useSyncExternalStore } from 'react';
import { METHOD_LABEL, ORDER_TYPE_LABEL, orderNo, PAYMENT_LABEL, pctLabel, rp, type OrderDetail } from './sales';

export type Transport = 'browser' | 'usb' | 'serial' | 'bluetooth';
export interface HwSettings {
  transport: Transport;
  columns: 32 | 48;
  /** print the receipt as soon as a payment is recorded */
  autoReceipt: boolean;
  /** print kitchen tickets as soon as a payment is recorded (outlets without a kitchen screen) */
  autoKitchen: boolean;
  /** pulse the cash drawer on a cash payment (drawer cabled to the printer) */
  kickOnCash: boolean;
  baud: number;
  label?: string;
}
export const TRANSPORT_LABEL: Record<Transport, string> = { browser: 'Dialog cetak browser', usb: 'USB', serial: 'Serial / COM', bluetooth: 'Bluetooth' };
const DEFAULTS: HwSettings = { transport: 'browser', columns: 32, autoReceipt: false, autoKitchen: false, kickOnCash: true, baud: 9600 };

const KEY = 'tos-hw';
const listeners = new Set<() => void>();
let cache: { raw: string | null; v: HwSettings } | null = null;
export function hwSettings(): HwSettings {
  if (typeof window === 'undefined') return DEFAULTS;
  const raw = localStorage.getItem(KEY);
  if (!cache || cache.raw !== raw) {
    let v = DEFAULTS;
    try {
      v = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
    } catch {
      /* broken value: defaults */
    }
    cache = { raw, v };
  }
  return cache.v;
}
export function saveHw(patch: Partial<HwSettings>) {
  localStorage.setItem(KEY, JSON.stringify({ ...hwSettings(), ...patch }));
  if (patch.transport) void disconnect();
  listeners.forEach((f) => f());
}
export function useHw(): HwSettings {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    hwSettings,
    () => DEFAULTS,
  );
}
export const supports = (t: Transport) => {
  if (typeof navigator === 'undefined') return false;
  const n = navigator as any;
  return t === 'browser' || (t === 'usb' && !!n.usb) || (t === 'serial' && !!n.serial) || (t === 'bluetooth' && !!n.bluetooth);
};

// ------------------------------------------------------------ transports
interface Conn {
  label: string;
  write(b: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
let conn: Conn | null = null;
let connecting: Promise<Conn> | null = null;

async function openUsb(request: boolean): Promise<Conn | null> {
  const usb = (navigator as any).usb;
  const dev = request ? await usb.requestDevice({ filters: [] }) : (await usb.getDevices())[0];
  if (!dev) return null;
  if (!dev.opened) await dev.open();
  if (dev.configuration === null) await dev.selectConfiguration(1);
  for (const itf of dev.configuration.interfaces) {
    for (const alt of itf.alternates) {
      const ep = alt.endpoints.find((e: any) => e.direction === 'out' && e.type === 'bulk');
      if (!ep) continue;
      if (!itf.claimed) await dev.claimInterface(itf.interfaceNumber);
      if (alt.alternateSetting) await dev.selectAlternateInterface(itf.interfaceNumber, alt.alternateSetting);
      return {
        label: dev.productName || 'Printer USB',
        write: async (b) => {
          for (let i = 0; i < b.length; i += 4096) await dev.transferOut(ep.endpointNumber, b.slice(i, i + 4096));
        },
        close: () => dev.close(),
      };
    }
  }
  throw new Error('Perangkat USB ini tidak punya jalur kirim data printer');
}

async function openSerial(request: boolean, baud: number): Promise<Conn | null> {
  const serial = (navigator as any).serial;
  const port = request ? await serial.requestPort() : (await serial.getPorts())[0];
  if (!port) return null;
  if (!port.writable) await port.open({ baudRate: baud });
  const info = port.getInfo?.() ?? {};
  return {
    label: info.usbProductId ? `Serial ${info.usbVendorId?.toString(16)}:${info.usbProductId.toString(16)}` : 'Printer serial',
    write: async (b) => {
      const w = port.writable.getWriter();
      try {
        await w.write(b);
      } finally {
        w.releaseLock();
      }
    },
    close: () => port.close(),
  };
}

/** GATT services that cheap ESC/POS BLE printers expose (write characteristic inside). */
const BLE_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455', '0000ff00-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb'];
async function openBluetooth(request: boolean): Promise<Conn | null> {
  const bt = (navigator as any).bluetooth;
  const dev = request ? await bt.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES }) : bt.getDevices ? (await bt.getDevices())[0] : null;
  if (!dev) return null;
  const server = await dev.gatt.connect();
  for (const svc of await server.getPrimaryServices()) {
    for (const ch of await svc.getCharacteristics()) {
      if (!ch.properties.write && !ch.properties.writeWithoutResponse) continue;
      return {
        label: dev.name || 'Printer Bluetooth',
        write: async (b) => {
          for (let i = 0; i < b.length; i += 180) {
            const part = b.slice(i, i + 180);
            if (ch.properties.writeWithoutResponse) await ch.writeValueWithoutResponse(part);
            else await ch.writeValue(part);
          }
        },
        close: async () => dev.gatt.disconnect(),
      };
    }
  }
  throw new Error('Printer Bluetooth ini tidak dikenali (tidak ada karakteristik tulis)');
}

/** Connects to the configured printer. `request` shows the browser's device picker (needs a click). */
export async function connect(request = false): Promise<Conn> {
  if (conn) return conn;
  if (connecting) return connecting;
  const s = hwSettings();
  connecting = (async () => {
    if (!supports(s.transport)) throw new Error(`Browser ini tidak mendukung printer ${TRANSPORT_LABEL[s.transport]}. Pakai Chrome atau Edge.`);
    const c = s.transport === 'usb' ? await openUsb(request) : s.transport === 'serial' ? await openSerial(request, s.baud) : s.transport === 'bluetooth' ? await openBluetooth(request) : null;
    if (!c) throw new Error('Printer belum dipilih. Buka Perangkat → Pilih printer.');
    conn = c;
    if (request) saveHw({ label: c.label });
    listeners.forEach((f) => f());
    return c;
  })().finally(() => {
    connecting = null;
  });
  return connecting;
}
export async function disconnect() {
  const c = conn;
  conn = null;
  if (c) await c.close().catch(() => undefined);
}
export const connectedLabel = () => conn?.label ?? null;

async function send(bytes: Uint8Array) {
  const c = await connect(false);
  try {
    await c.write(bytes);
  } catch (e) {
    // a printer that was switched off: reconnect once
    conn = null;
    const again = await connect(false).catch(() => null);
    if (!again) throw e;
    await again.write(bytes);
  }
}

/** True when it printed directly; false when this till uses the browser print dialog (the caller prints the CSS slip). */
export async function printLines(lines: SlipLine[], o: { kick?: boolean } = {}): Promise<boolean> {
  const s = hwSettings();
  if (s.transport === 'browser') return false;
  await send(encodeEscPos(lines, { columns: s.columns, kick: o.kick }));
  return true;
}
/** Pulses the drawer through the printer. False when there is no direct printer (browser printing cannot do it). */
export async function kickDrawer(): Promise<boolean> {
  if (hwSettings().transport === 'browser') return false;
  await send(drawerKickBytes());
  return true;
}

// ------------------------------------------------------------ slips
const when = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });

export function receiptLines(order: OrderDetail, o: { tenant: string; cashier: string }): SlipLine[] {
  const L: SlipLine[] = [
    { t: 'text', text: o.tenant, align: 'center', bold: true, tall: true },
    { t: 'text', text: order.outlet.name, align: 'center' },
  ];
  if (order.outlet.address) L.push({ t: 'text', text: order.outlet.address, align: 'center' });
  if (order.pricing.receiptHeader) L.push({ t: 'text', text: order.pricing.receiptHeader, align: 'center' });
  L.push({ t: 'hr' });
  if (order.offline?.pending) L.push({ t: 'row', left: 'No. offline', right: order.offline.ref ?? '', bold: true });
  else L.push({ t: 'row', left: 'No.', right: orderNo(order.number), bold: true });
  if (order.offline?.ref && !order.offline.pending) L.push({ t: 'row', left: 'Ref. offline', right: order.offline.ref });
  L.push({ t: 'row', left: `${ORDER_TYPE_LABEL[order.type]}${order.tableLabel ? ` - Meja ${order.tableLabel}` : ''}`, right: when(order.createdAt) });
  if (order.customer) L.push({ t: 'row', left: 'Member', right: order.customer.name });
  else if (order.customerName) L.push({ t: 'row', left: 'Pelanggan', right: order.customerName });
  L.push({ t: 'row', left: 'Kasir', right: o.cashier }, { t: 'hr' });
  for (const i of order.items.filter((i) => i.status !== 'cancelled')) {
    L.push({ t: 'row', left: `${i.qty}x ${i.name}`, right: rp(i.gross) });
    if (i.modifiers.length) L.push({ t: 'text', text: `  ${i.modifiers.map((m) => m.name).join(', ')}` });
    if (i.note) L.push({ t: 'text', text: `  "${i.note}"` });
    if (i.itemDiscount > 0) L.push({ t: 'row', left: '  Diskon', right: `-${rp(i.itemDiscount)}` });
  }
  L.push({ t: 'hr' }, { t: 'row', left: 'Subtotal', right: rp(order.subtotal) });
  for (const p of order.promotions ?? []) L.push({ t: 'row', left: `${p.source === 'reward' ? 'Tukar poin' : p.voucher ? 'Voucher' : 'Promo'} ${p.name}`, right: `-${rp(p.amount)}` });
  if (order.orderDiscount > 0) L.push({ t: 'row', left: 'Diskon order', right: `-${rp(order.orderDiscount)}` });
  if (order.service > 0) L.push({ t: 'row', left: `Service ${pctLabel(order.pricing.serviceRateBp)}%`, right: rp(order.service) });
  if (order.tax > 0) L.push({ t: 'row', left: `${order.pricing.taxName} ${pctLabel(order.pricing.taxRateBp)}%`, right: rp(order.tax) });
  L.push({ t: 'row', left: 'TOTAL', right: rp(order.total), bold: true, big: true });
  for (const p of order.payments.filter((p) => p.status === 'succeeded')) {
    L.push({ t: 'row', left: METHOD_LABEL[p.method], right: rp(p.tendered ?? p.amount) });
    if (p.change) L.push({ t: 'row', left: 'Kembali', right: rp(p.change) });
  }
  L.push({ t: 'row', left: 'Status', right: PAYMENT_LABEL[order.paymentStatus][0] });
  if (order.customer && order.paymentStatus === 'paid') L.push({ t: 'row', left: 'Saldo poin', right: String(order.customer.points) });
  L.push({ t: 'hr' });
  L.push({ t: 'text', text: order.offline?.pending ? 'Transaksi offline - nomor pesanan diberikan saat tersinkron' : `Kode pesanan ${order.code}`, align: 'center' });
  if (order.pricing.receiptFooter) L.push({ t: 'text', text: order.pricing.receiptFooter, align: 'center' });
  return L;
}

/** One ticket per station, cut between them. */
export function kitchenLines(order: OrderDetail, stations: Map<string, string>): SlipLine[] {
  const items = order.items.filter((i) => i.status !== 'cancelled');
  const groups = new Map<string, typeof items>();
  for (const i of items) groups.set(i.stationId ?? '', [...(groups.get(i.stationId ?? '') ?? []), i]);
  const at = new Date(order.sentToKitchenAt ?? order.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const L: SlipLine[] = [];
  [...groups.entries()].forEach(([sid, its], n, all) => {
    if (n > 0) L.push({ t: 'cut' });
    L.push({ t: 'text', text: `${(stations.get(sid) ?? (sid ? 'Stasiun' : 'Dapur')).toUpperCase()}${all.length > 1 ? ` ${n + 1}/${all.length}` : ''}`, align: 'center', bold: true });
    L.push({ t: 'row', left: order.offline?.pending ? (order.offline.ref ?? '') : orderNo(order.number), right: order.tableLabel ? `MEJA ${order.tableLabel}` : ORDER_TYPE_LABEL[order.type].toUpperCase(), big: true });
    L.push({ t: 'row', left: `${order.customerName ?? ''}${order.channel === 'self_order' ? ' - QR' : ''}`, right: at }, { t: 'hr' });
    for (const i of its) {
      L.push({ t: 'text', text: `${i.qty}x ${i.name}`, bold: true, tall: true });
      if (i.modifiers.length) L.push({ t: 'text', text: `  ${i.modifiers.map((m) => m.name).join(', ')}` });
      if (i.note) L.push({ t: 'text', text: `  >> ${i.note}` });
    }
    if (order.note) L.push({ t: 'hr' }, { t: 'text', text: `Catatan: ${order.note}` });
    L.push({ t: 'hr' }, { t: 'text', text: order.offline?.pending ? 'OFFLINE' : order.code, align: 'center' });
  });
  return L;
}

export function testLines(s: HwSettings): SlipLine[] {
  return [
    { t: 'text', text: 'TENANT OS', align: 'center', bold: true, big: true },
    { t: 'text', text: 'Tes printer', align: 'center' },
    { t: 'hr' },
    { t: 'row', left: 'Jalur', right: TRANSPORT_LABEL[s.transport] },
    { t: 'row', left: 'Lebar kertas', right: s.columns === 48 ? '80 mm (48 kolom)' : '58 mm (32 kolom)' },
    { t: 'row', left: 'Waktu', right: new Date().toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }) },
    { t: 'hr', char: '=' },
    { t: 'text', text: '0123456789'.repeat(Math.ceil(s.columns / 10)).slice(0, s.columns) },
    { t: 'text', text: 'Bila baris angka di atas terpotong, pilih lebar kertas yang lebih kecil.', align: 'center' },
  ];
}
