import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { buildOpenApi, configureApp } from './bootstrap';

async function main() {
  const app = await NestFactory.create(AppModule, { bodyParser: true, rawBody: true });
  const cfg = configureApp(app);
  if (cfg.NODE_ENV !== 'production') SwaggerModule.setup('api/docs', app, buildOpenApi(app));
  await app.listen(cfg.API_PORT, '0.0.0.0');
  new Logger('TENANT OS').log(`API listening on :${cfg.API_PORT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
