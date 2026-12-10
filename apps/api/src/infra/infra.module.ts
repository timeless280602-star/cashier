import { Global, Module } from '@nestjs/common';
import { CONFIG, loadConfig } from '../config';
import { DbService } from './db.service';
import { RateLimiter, RedisService } from './redis.service';
import { AuditService } from '../modules/audit/audit.service';
import { AuthGuard } from '../common/auth.guard';
import { RealtimeService } from './realtime.service';

@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: () => loadConfig() }, DbService, RedisService, RateLimiter, AuditService, AuthGuard, RealtimeService],
  exports: [CONFIG, DbService, RedisService, RateLimiter, AuditService, AuthGuard, RealtimeService],
})
export class InfraModule {}
