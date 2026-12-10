import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { loadConfig } from './config';
import { RealtimeService } from './infra/realtime.service';

/** Shared by main.ts and the integration tests so tests exercise the real HTTP stack. */
export function configureApp(app: INestApplication) {
  const cfg = loadConfig();
  const http = app.getHttpAdapter().getInstance();
  if (cfg.TRUST_PROXY) http.set('trust proxy', 1);
  http.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.enableShutdownHooks();
  app.get(RealtimeService).attach(app.getHttpServer());
  return cfg;
}

export function buildOpenApi(app: INestApplication) {
  const doc = new DocumentBuilder()
    .setTitle('TENANT OS API')
    .setVersion('0.1.0')
    .addCookieAuth('tos_session')
    .build();
  return SwaggerModule.createDocument(app, doc);
}
