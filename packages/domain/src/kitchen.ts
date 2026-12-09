/**
 * Kitchen display rules. Each order item is prepared at one station and has its own status;
 * the order's fulfillment status (pending → preparing → ready) is derived from its items.
 * Completed and cancelled are set on the order explicitly (served / handed over, or voided).
 */
export const ITEM_STATUSES = ['pending', 'preparing', 'ready', 'cancelled'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** Fulfillment derived from item statuses; cancelled items are ignored. */
export function deriveFulfillment(items: ReadonlyArray<ItemStatus>): 'pending' | 'preparing' | 'ready' {
  const live = items.filter((s) => s !== 'cancelled');
  if (live.length > 0 && live.every((s) => s === 'ready')) return 'ready';
  if (live.some((s) => s === 'preparing' || s === 'ready')) return 'preparing';
  return 'pending';
}

const ITEM_NEXT: Partial<Record<ItemStatus, ItemStatus>> = { pending: 'preparing', preparing: 'ready' };
/** Forward one step, or back one step ("recall") from ready to preparing. */
export function canMoveItem(from: ItemStatus, to: ItemStatus): boolean {
  return ITEM_NEXT[from] === to || (from === 'ready' && to === 'preparing') || (from === 'pending' && to === 'ready');
}

/** Ticket age thresholds (minutes) for the KDS colour: fresh, attention, late. */
export function ticketAge(sentAt: Date | string, now: Date = new Date(), warnMin = 8, lateMin = 15): { minutes: number; level: 'fresh' | 'warn' | 'late' } {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(sentAt).getTime()) / 60_000));
  return { minutes, level: minutes >= lateMin ? 'late' : minutes >= warnMin ? 'warn' : 'fresh' };
}

export interface RouteInput {
  categoryId: string | null;
}
/**
 * Station for an item: the station its category is routed to at this outlet, else the outlet's
 * default station, else null (shown on "all stations" screens only).
 */
export function routeStation(item: RouteInput, routes: ReadonlyMap<string, string>, defaultStation: string | null): string | null {
  return (item.categoryId && routes.get(item.categoryId)) || defaultStation;
}
