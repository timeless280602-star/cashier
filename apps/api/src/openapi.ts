/** Writes the OpenAPI document to stdout without starting the server: node dist/openapi.js > openapi.json */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { buildOpenApi, configureApp } from './bootstrap';

(async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app);
  process.stdout.write(JSON.stringify(buildOpenApi(app), null, 2));
  await app.close();
})();
