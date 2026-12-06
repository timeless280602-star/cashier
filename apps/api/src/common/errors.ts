import { HttpException, HttpStatus } from '@nestjs/common';

export class AppError extends HttpException {
  constructor(status: HttpStatus, code: string, message: string, details?: unknown) {
    super({ error: { code, message, details } }, status);
  }
}

export const notFound = (what = 'Data') => new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${what} tidak ditemukan`);
export const forbidden = (message = 'Anda tidak memiliki izin untuk aksi ini') =>
  new AppError(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
export const unauthorized = (message = 'Silakan masuk terlebih dahulu') =>
  new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
export const conflict = (code: string, message: string) => new AppError(HttpStatus.CONFLICT, code, message);
export const badRequest = (code: string, message: string, details?: unknown) =>
  new AppError(HttpStatus.BAD_REQUEST, code, message, details);
export const tooMany = (retryAfterSec: number) =>
  new AppError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', `Terlalu banyak percobaan. Coba lagi dalam ${Math.ceil(retryAfterSec / 60)} menit.`, {
    retryAfterSec,
  });
