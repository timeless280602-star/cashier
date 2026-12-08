'use client';
import { createContext, useContext } from 'react';
import type { Discount, PricingResult } from '@tenant-os/domain';
import type { MenuProduct, OrderDetail, PosMenu } from '@/lib/sales';
import type { Cart, CartLine } from './cart';

export interface DeviceInfo {
  device: { id: string; name: string; type: 'pos' | 'kds' };
  outlet: { id: string; name: string; code: string };
  tenant: { name: string; brandColor: string };
  staff: { membershipId: string; name: string; roleName: string }[];
}

export interface Approver {
  membershipId: string;
  pin: string;
}

export type Modal =
  | { k: 'mods'; productId: string; edit?: CartLine }
  | { k: 'pay'; target: 'cart' | OrderDetail }
  | { k: 'receipt'; order: OrderDetail; change: number | null }
  | { k: 'held' }
  | { k: 'orders' }
  | { k: 'stock' }
  | null;

export interface PosX {
  menu: PosMenu;
  dev: DeviceInfo;
  operator: { name: string; permissions: string[] };
  cart: Cart;
  held: Cart[];
  priced: { ok: true; r: PricingResult } | { ok: false; message: string };
  sel: string | null;
  setSel: (id: string | null) => void;
  modal: Modal;
  setModal: (m: Modal) => void;
  sheet: boolean;
  setSheet: (o: boolean) => void;
  online: boolean;
  add: (p: MenuProduct) => void;
  commitMods: (p: MenuProduct, optionIds: string[], qty: number, edit?: CartLine) => void;
  qty: (id: string, q: number) => void;
  remove: (id: string) => void;
  lineDiscount: (id: string, d: Discount | null) => void;
  note: (id: string, n: string) => void;
  setCart: (patch: Partial<Cart>) => void;
  orderDiscount: (d: Discount | null) => void;
  clear: () => void;
  hold: () => void;
  resume: (clientRef: string) => void;
  /** creates the server order for the current cart (once), asking a manager when the server needs approval */
  submitCart: () => Promise<OrderDetail>;
  finishCart: () => void;
  requireApproval: (reason: string) => Promise<Approver>;
  /** manager-PIN prompt shown on top of whatever dialog asked for it */
  approval: { reason: string; resolve: (a: Approver) => void; reject: (e: Error) => void } | null;
  closeApproval: () => void;
  refreshMenu: () => void;
}

export const PosContext = createContext<PosX | null>(null);
export function usePos(): PosX {
  const x = useContext(PosContext);
  if (!x) throw new Error('usePos outside PosContext');
  return x;
}
