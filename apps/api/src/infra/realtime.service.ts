import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { canAccessOutlet, type TenantAuth } from '../common/auth-context';
import { AuthGuard } from '../common/auth.guard';
import { CONFIG, type AppConfig } from '../config';
import type { Tx } from '@tenant-os/db';
import { DbService } from './db.service';
import { RedisService } from './redis.service';

export const REALTIME_PATH = '/api/v1/rt';
/** What changed; clients refetch the matching query. Payloads never carry business data. */
export type RealtimeTopic = 'kds' | 'orders' | 'floor' | 'reservations' | 'catalog' | 'selforder';

const parseCookies = (header?: string) =>
  Object.fromEntries(
    (header ?? '')
      .split(';')
      .map((p) => p.trim().split('='))
      .filter(([k, v]) => k && v)
      .map(([k, v]) => [k, decodeURIComponent(v!)]),
  ) as Record<string, string>;

/**
 * Socket.IO on the API's HTTP server, with the Redis adapter so several API instances share rooms.
 * A socket authenticates with the same session cookie as HTTP and joins one room per outlet it
 * may see: `t:{tenant}:o:{outlet}`. Events are only "something changed" hints; data is fetched
 * through the normal, permission-checked HTTP endpoints.
 */
@Injectable()
export class RealtimeService implements OnApplicationShutdown {
  private io?: Server;
  private conns: { quit: () => Promise<unknown> }[] = [];
  private readonly log = new Logger('Realtime');
  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly redis: RedisService,
    private readonly guard: AuthGuard,
    private readonly db: DbService,
  ) {}

  attach(http: HttpServer) {
    if (this.io) return;
    const io = new Server(http, {
      path: REALTIME_PATH,
      // no trailing slash: the web app proxies /api/* through Next.js, which redirects "/rt/" to "/rt"
      addTrailingSlash: false,
      serveClient: false,
      transports: ['polling', 'websocket'],
      // Cross-site WebSocket hijacking: only the web app's own origin may connect. Browsers omit
      // Origin on same-origin GETs (the long-polling handshake), so those are accepted only when the
      // browser itself vouches for them with Sec-Fetch-Site: same-origin.
      allowRequest: (req, cb) => {
        const origin = req.headers.origin;
        cb(null, origin ? origin === this.cfg.WEB_ORIGIN : req.headers['sec-fetch-site'] === 'same-origin');
      },
    });
    const pub = this.redis.client.duplicate();
    const sub = this.redis.client.duplicate();
    this.conns = [pub, sub];
    io.adapter(createAdapter(pub, sub, { key: 'tos:rt' }));
    io.use(async (socket, next) => {
      try {
        const { auth } = await this.guard.resolve(parseCookies(socket.handshake.headers.cookie));
        if (!auth?.tenant) return next(new Error('unauthorized'));
        socket.data.auth = auth;
        next();
      } catch (e) {
        next(e as Error);
      }
    });
    io.on('connection', (socket: Socket) => {
      const auth = socket.data.auth as NonNullable<Awaited<ReturnType<AuthGuard['resolve']>>['auth']>;
      const t = auth.tenant!;
      socket.on('watch', (outletId: unknown, ack?: (r: { ok: boolean }) => void) => {
        const ok = typeof outletId === 'string' && /^[0-9a-f-]{36}$/i.test(outletId) && canAccessOutlet(auth as TenantAuth, outletId);
        if (ok) socket.join(`t:${t.id}:o:${outletId}`);
        if (typeof ack === 'function') ack({ ok });
      });
      if (auth.device) socket.join(`t:${t.id}:o:${auth.device.outletId}`);
    });
    this.io = io;
    this.log.log(`socket.io on ${REALTIME_PATH}`);
  }

  /** Tell every screen of an outlet that a topic changed. Call after the transaction committed. */
  emit(tenantId: string, outletId: string, topic: RealtimeTopic, data: Record<string, string | number | null> = {}) {
    this.io?.to(`t:${tenantId}:o:${outletId}`).emit('changed', { topic, ...data });
  }

  /** Emit once the transaction commits, so screens never refetch stale data. */
  emitAfter(tx: Tx, tenantId: string, outletId: string, topics: RealtimeTopic[], data: Record<string, string | number | null> = {}) {
    this.db.afterCommit(tx, () => {
      for (const t of topics) this.emit(tenantId, outletId, t, data);
    });
  }

  async onApplicationShutdown() {
    await new Promise<void>((r) => (this.io ? this.io.close(() => r()) : r()));
    // the adapter's own Redis connections keep the process alive otherwise
    await Promise.allSettled(this.conns.map((c) => c.quit()));
  }
}
