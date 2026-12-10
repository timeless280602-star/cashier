import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import sharp, { type Sharp } from 'sharp';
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

  /**
   * The business logo (square, transparent background kept) and the colours in it, so the owner can theme the app
   * from the logo. Stored like menu photos: 512 px and a 128 px thumbnail.
   */
  @Post('logo')
  @RequirePermissions('tenant.settings.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async logo(@TenantAuthParam() auth: TenantAuth, @UploadedFile() file: { buffer: Buffer; mimetype: string; size: number } | undefined, @Req() req: Request) {
    const key = await this.store(file, async (base) => {
      const clear = { r: 0, g: 0, b: 0, alpha: 0 };
      return {
        main: await base.clone().resize(512, 512, { fit: 'contain', background: clear }).webp({ quality: 90, alphaQuality: 90 }).toBuffer({ resolveWithObject: true }),
        thumb: await base.clone().resize(128, 128, { fit: 'contain', background: clear }).webp({ quality: 85 }).toBuffer(),
        palette: await palette(base),
      };
    }, auth, req, 'logo');
    return { logoUrl: `/api/v1/media/${key.key}`, palette: key.palette };
  }

  /** A wide photo for the top of the QR self-order menu (1600×640). */
  @Post('cover')
  @RequirePermissions('tenant.settings.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async cover(@TenantAuthParam() auth: TenantAuth, @UploadedFile() file: { buffer: Buffer; mimetype: string; size: number } | undefined, @Req() req: Request) {
    const key = await this.store(file, async (base) => ({
      main: await base.clone().resize(1600, 640, { fit: 'cover', position: 'attention' }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true }),
      thumb: await base.clone().resize(480, 192, { fit: 'cover', position: 'attention' }).webp({ quality: 72 }).toBuffer(),
      palette: [] as string[],
    }), auth, req, 'cover');
    return { coverUrl: `/api/v1/media/${key.key}` };
  }

  @Delete('logo')
  @HttpCode(204)
  @RequirePermissions('tenant.settings.manage')
  clearLogo(@TenantAuthParam() auth: TenantAuth, @Req() req: Request) {
    return this.clear(auth, 'logo', req);
  }

  @Delete('cover')
  @HttpCode(204)
  @RequirePermissions('tenant.settings.manage')
  clearCover(@TenantAuthParam() auth: TenantAuth, @Req() req: Request) {
    return this.clear(auth, 'cover', req);
  }

  private async clear(auth: TenantAuth, kind: 'logo' | 'cover', req: Request) {
    await this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      await tx.tenant.update({ where: { id: auth.tenant.id }, data: kind === 'logo' ? { logoKey: null } : { coverKey: null } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: `tenant.${kind}_removed`, entityType: 'tenant', entityId: auth.tenant.id, ip: clientIp(req) });
    });
  }

  private async store(
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
    render: (base: Sharp) => Promise<{ main: { data: Buffer; info: { width: number; height: number } }; thumb: Buffer; palette: string[] }>,
    auth: TenantAuth,
    req: Request,
    kind: 'logo' | 'cover',
  ) {
    if (!file) throw badRequest('FILE_REQUIRED', 'Pilih file gambar');
    if (!ACCEPT.has(file.mimetype)) throw badRequest('UNSUPPORTED_IMAGE', 'Format gambar harus JPG, PNG, WebP, HEIC, atau AVIF');
    let out: Awaited<ReturnType<typeof render>>;
    try {
      out = await render(sharp(file.buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate());
    } catch {
      throw badRequest('INVALID_IMAGE', 'File bukan gambar yang valid');
    }
    const id = randomBytes(15).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(24, '0').slice(0, 24);
    const dir = path.resolve(this.cfg.MEDIA_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.webp`), out.main.data);
    await writeFile(path.join(dir, `${id}-t.webp`), out.thumb);
    const key = `${id}.webp`;
    await this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      await tx.media.create({ data: { key, tenantId: auth.tenant.id, mime: 'image/webp', bytes: out.main.data.length, width: out.main.info.width, height: out.main.info.height, createdBy: auth.user.id } });
      await tx.tenant.update({ where: { id: auth.tenant.id }, data: kind === 'logo' ? { logoKey: key } : { coverKey: key } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: `tenant.${kind}_updated`, entityType: 'tenant', entityId: auth.tenant.id, data: { key, originalBytes: file.size }, ip: clientIp(req) });
    });
    return { key, palette: out.palette };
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

/**
 * Up to five colours from a logo, most characteristic first: opaque pixels are bucketed, near-white paper is ignored,
 * colourful buckets outrank grey ones, and near-duplicates merge.
 */
export async function palette(base: Sharp): Promise<string[]> {
  const { data, info } = await base.clone().resize(48, 48, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < info.width * info.height * 4; i += 4) {
    const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    if (a < 128 || Math.min(r, g, b) > 236) continue;
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(k, e);
  }
  const cands = [...buckets.values()].map((e) => {
    const [r, g, b] = [e.r / e.n, e.g / e.n, e.b / e.n];
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    return { r, g, b, score: e.n * (0.35 + sat) };
  });
  cands.sort((x, y) => y.score - x.score);
  const picked: typeof cands = [];
  for (const c of cands) {
    if (picked.some((p) => Math.hypot(p.r - c.r, p.g - c.g, p.b - c.b) < 48)) continue;
    picked.push(c);
    if (picked.length === 5) break;
  }
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  return picked.map((c) => `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`.toUpperCase());
}
