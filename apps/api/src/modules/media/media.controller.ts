import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Controller, Get, Inject, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import sharp from 'sharp';
import { clientIp, Public, RequirePermissions, TenantAuthParam, type TenantAuth } from '../../common/auth-context';
import { badRequest, notFound } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';

const MAX_UPLOAD = 8 * 1024 * 1024;
const ACCEPT = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif']);
const FILE_RE = /^([a-z0-9]{24})(-t)?\.webp$/;

/**
 * Menu photos. Every upload is decoded and re-encoded (never stored as sent): auto-rotated,
 * metadata (EXIF, GPS) stripped, cropped to the 4:3 contact-sheet frame and written as WebP in
 * two sizes: 960×720 for detail and 320×240 for tiles. Files are named by a random key.
 * Storage is a local directory (a Docker volume) behind this controller; an S3 adapter can
 * replace it without changing clients.
 */
@ApiTags('media')
@Controller('media')
export class MediaController {
  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @RequirePermissions('catalog.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async upload(@TenantAuthParam() auth: TenantAuth, @UploadedFile() file: { buffer: Buffer; mimetype: string; size: number } | undefined, @Req() req: Request) {
    if (!file) throw badRequest('FILE_REQUIRED', 'Pilih file gambar');
    if (!ACCEPT.has(file.mimetype)) throw badRequest('UNSUPPORTED_IMAGE', 'Format gambar harus JPG, PNG, WebP, HEIC, atau AVIF');
    let main: { data: Buffer; info: { width: number; height: number } };
    let thumb: Buffer;
    try {
      const base = sharp(file.buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate();
      main = await base.clone().resize(960, 720, { fit: 'cover', position: 'attention' }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
      thumb = await base.clone().resize(320, 240, { fit: 'cover', position: 'attention' }).webp({ quality: 74 }).toBuffer();
    } catch {
      throw badRequest('INVALID_IMAGE', 'File bukan gambar yang valid');
    }
    const id = randomBytes(15).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(24, '0').slice(0, 24);
    const dir = path.resolve(this.cfg.MEDIA_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.webp`), main.data);
    await writeFile(path.join(dir, `${id}-t.webp`), thumb);
    const key = `${id}.webp`;
    await this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      await tx.media.create({ data: { key, tenantId: auth.tenant.id, mime: 'image/webp', bytes: main.data.length, width: main.info.width, height: main.info.height, createdBy: auth.user.id } });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'media.uploaded',
        entityType: 'media',
        entityId: key,
        data: { originalBytes: file.size, storedBytes: main.data.length + thumb.length },
        ip: clientIp(req),
      });
    });
    return { key, url: `/api/v1/media/${key}`, thumbUrl: `/api/v1/media/${id}-t.webp`, bytes: main.data.length, originalBytes: file.size };
  }

  /** Public: menu photos are shown on customer-facing menus later. Keys are random and unguessable. */
  @Get(':file')
  @Public()
  async get(@Param('file') file: string, @Res() res: Response) {
    if (!FILE_RE.test(file)) throw notFound('Gambar');
    try {
      const data = await readFile(path.join(path.resolve(this.cfg.MEDIA_DIR), file));
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
      res.send(data);
    } catch {
      throw notFound('Gambar');
    }
  }
}
