import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth-context';
import { DbService } from '../../infra/db.service';
import { RedisService } from '../../infra/redis.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  async check() {
    const [db, redis] = await Promise.all([
      this.db.app.$queryRaw`SELECT 1`.then(() => 'ok', () => 'down'),
      this.redis.client.ping().then(() => 'ok', () => 'down'),
    ]);
    if (db !== 'ok' || redis !== 'ok') throw new ServiceUnavailableException({ error: { code: 'UNHEALTHY', message: 'unhealthy', details: { db, redis } } });
    return { status: 'ok', db, redis };
  }
}
