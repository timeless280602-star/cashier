import { applyDecorators, Body, PipeTransform, Query } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import type { ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { badRequest } from './errors';

export class ZodPipe implements PipeTransform {
  constructor(private readonly schema: ZodTypeAny) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value ?? {});
    if (!r.success) {
      const fields: Record<string, string> = {};
      for (const i of r.error.issues) fields[i.path.join('.') || '_'] ??= i.message;
      throw badRequest('VALIDATION', 'Data tidak valid', { fields });
    }
    return r.data;
  }
}

/** Validated request body + OpenAPI schema from the same zod definition. */
export const ZBody = (schema: ZodTypeAny) => Body(new ZodPipe(schema));
export const ZQuery = (schema: ZodTypeAny) => Query(new ZodPipe(schema));
export const ApiZodBody = (schema: ZodTypeAny) =>
  applyDecorators(ApiBody({ schema: (zodToJsonSchema as (s: unknown, o: unknown) => object)(schema, { target: 'openApi3' }) as any }));
