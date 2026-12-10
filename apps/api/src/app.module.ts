import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { loadConfig } from './config';
import { AuthGuard } from './common/auth.guard';
import { AllExceptionsFilter } from './common/exception.filter';
import { OriginCheckMiddleware } from './common/origin.middleware';
import { InfraModule } from './infra/infra.module';
import { AuditController } from './modules/audit/audit.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { SessionService } from './modules/auth/session.service';
import { DevicesController } from './modules/devices/devices.controller';
import { HealthController } from './modules/health/health.controller';
import { MembersController } from './modules/members/members.controller';
import { MembersService } from './modules/members/members.service';
import { PlatformController } from './modules/platform/platform.controller';
import { TenantController } from './modules/tenant/tenant.controller';

@Module({
  imports: [InfraModule],
  controllers: [HealthController, AuthController, TenantController, MembersController, DevicesController, AuditController, PlatformController],
  providers: [
    AuthService,
    SessionService,
    MembersService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    const origin = loadConfig().WEB_ORIGIN;
    consumer.apply((req: any, res: any, next: any) => new OriginCheckMiddleware(origin).use(req, res, next)).forRoutes('*');
  }
}
