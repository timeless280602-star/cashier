import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@tenant-os/db';
import type { Response } from 'express';

/** Every error leaves the API as { error: { code, message, details? } }. Internals are never leaked. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const body = exception.getResponse() as any;
      const status = exception.getStatus();
      if (body?.error) {
        if (body.error.details?.retryAfterSec) res.setHeader('Retry-After', String(body.error.details.retryAfterSec));
        return res.status(status).json(body);
      }
      return res.status(status).json({ error: { code: httpCode(status), message: body?.message ?? exception.message } });
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002')
        return res.status(409).json({ error: { code: 'DUPLICATE', message: 'Data dengan nilai tersebut sudah ada' } });
      if (exception.code === 'P2025') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Data tidak ditemukan' } });
      if (exception.code === 'P2003')
        return res.status(400).json({ error: { code: 'INVALID_REFERENCE', message: 'Data rujukan tidak valid' } });
    }
    this.log.error(exception instanceof Error ? exception.stack : String(exception));
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Terjadi kesalahan pada server' } });
  }
}

function httpCode(status: number) {
  return ({ 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 413: 'PAYLOAD_TOO_LARGE' } as Record<number, string>)[status] ?? 'ERROR';
}
