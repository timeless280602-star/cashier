/** Writes the OpenAPI document to stdout without starting the server: node dist/openapi.js > openapi.json */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { buildOpenApi, configureApp } from './bootstrap';

(async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app);
  // exit as soon as the document is flushed: closing the app would race the realtime adapter's
  // Redis connections that are still starting up
  process.stdout.write(JSON.stringify(buildOpenApi(app), null, 2), () => process.exit(0));
})();
