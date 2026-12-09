'use client';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

export type Topic = 'kds' | 'orders' | 'floor' | 'reservations' | 'catalog' | 'selforder';
export interface ChangeEvent {
  topic: Topic | '*';
  orderId?: string;
  tableId?: string;
  /** selforder: new | held | expired */
  event?: string;
}

// One socket per tab, shared by every screen that listens. It goes through the web origin
// (/api is rewritten to the API), so the session cookie stays first-party.
let socket: Socket | null = null;
let users = 0;
function acquire() {
  if (!socket) socket = io({ path: '/api/v1/rt', addTrailingSlash: false, withCredentials: true, transports: ['polling', 'websocket'], reconnectionDelayMax: 10_000 });
  users++;
  return socket;
}
function release() {
  users--;
  if (users <= 0 && socket) {
    socket.disconnect();
    socket = null;
    users = 0;
  }
}

/**
 * Listen for "something changed" hints for one outlet. Events carry ids only; the handler refetches
 * through the normal endpoints. After a reconnect it is called with topic '*' so nothing missed
 * while offline stays stale. `live` is false while disconnected: callers should poll then.
 */
export function useLive(outletId: string | undefined, onChange: (e: ChangeEvent) => void) {
  const [live, setLive] = useState(false);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    if (!outletId) return;
    const s = acquire();
    let first = true;
    const watch = () => {
      s.emit('watch', outletId, () => undefined);
      setLive(true);
      if (!first) cb.current({ topic: '*' });
      first = false;
    };
    const down = () => setLive(false);
    const change = (e: ChangeEvent) => cb.current(e);
    if (s.connected) watch();
    s.on('connect', watch);
    s.on('disconnect', down);
    s.on('connect_error', down);
    s.on('changed', change);
    return () => {
      s.off('connect', watch);
      s.off('disconnect', down);
      s.off('connect_error', down);
      s.off('changed', change);
      release();
    };
  }, [outletId]);
  return live;
}
