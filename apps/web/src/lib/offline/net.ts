'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { onReach, reach } from '@/lib/api';

/**
 * Whether the till can reach the server. navigator.onLine only knows about the local network (a router without
 * internet still says "online"), so every request reports whether it got an answer, and while unreachable a small
 * probe runs until the server answers again.
 */
let reachable = true;
const subs = new Set<() => void>();
let probeTimer: ReturnType<typeof setInterval> | null = null;
let started = 0;

function set(ok: boolean) {
  if (ok === reachable) return;
  reachable = ok;
  for (const f of subs) f();
  if (!ok && !probeTimer) probeTimer = setInterval(probe, 8_000);
  if (ok && probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
}

/** Server time minus device time when last measured (ms); a wrong clock would date offline sales wrongly. */
export let clockOffsetMs = 0;

export async function probe() {
  try {
    const t0 = Date.now();
    const res = await reach('/api/v1/pos/ping', { cache: 'no-store', credentials: 'same-origin' });
    if (res.ok) {
      const body = (await res.json()) as { serverTime?: string };
      if (body.serverTime) clockOffsetMs = Date.parse(body.serverTime) - Math.round((t0 + Date.now()) / 2);
    }
  } catch {
    /* reach() already reported it */
  }
}

function start() {
  if (started++ > 0) return;
  reachable = navigator.onLine;
  onReach(set);
  window.addEventListener('offline', () => set(false));
  window.addEventListener('online', () => void probe());
  if (!reachable && !probeTimer) probeTimer = setInterval(probe, 8_000);
  void probe();
}

export function useReachable(): boolean {
  useEffect(() => start(), []);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => reachable,
    () => true,
  );
}

export const isReachable = () => reachable;
