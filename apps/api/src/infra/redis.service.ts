import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { CONFIG, type AppConfig } from '../config';
import { tooMany } from '../common/errors';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;
  constructor(@Inject(CONFIG) cfg: AppConfig) {
    this.client = new Redis(cfg.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
  }
  async onModuleDestroy() {
    await this.client.quit().catch(() => undefined);
  }
}

/**
 * Fixed-window failure counter. `hit` records a failure; `assertAllowed` throws 429 when the
 * limit is reached. Keys are global (rate limits are not tenant data) and prefixed `rl:`.
 */
@Injectable()
export class RateLimiter {
  constructor(private readonly redis: RedisService) {}

  async assertAllowed(key: string, limit: number) {
    const k = `rl:${key}`;
    const [count, ttl] = await Promise.all([this.redis.client.get(k), this.redis.client.ttl(k)]);
    if (count && Number(count) >= limit) throw tooMany(ttl > 0 ? ttl : 60);
  }

  async hit(key: string, windowSec: number) {
    const k = `rl:${key}`;
    const n = await this.redis.client.incr(k);
    if (n === 1) await this.redis.client.expire(k, windowSec);
    return n;
  }

  async reset(key: string) {
    await this.redis.client.del(`rl:${key}`);
  }
}
