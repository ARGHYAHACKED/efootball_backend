import {
  BadRequestException, Controller, Global, Injectable, Logger, Module, Post, Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { v2 as cloudinary } from 'cloudinary';
import { IsIn, IsOptional } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '../../config/configuration.js';
import { CurrentUser, type JwtUser } from '../../common/decorators/auth.decorators.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const FOLDERS = ['avatars', 'covers', 'evidence', 'posts', 'banners'] as const;
export type UploadFolder = (typeof FOLDERS)[number];

/** Detect image type from magic bytes; never trust the client-declared mimetype. */
export function sniffImage(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export interface StoredFile {
  url: string;
  key: string;
}

@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly cfg: AppConfig;

  constructor(config: ConfigService) {
    this.cfg = config.getOrThrow<AppConfig>('app');
    if (this.cfg.cloudinary.enabled) {
      cloudinary.config({
        cloud_name: this.cfg.cloudinary.cloudName,
        api_key: this.cfg.cloudinary.apiKey,
        api_secret: this.cfg.cloudinary.apiSecret,
        secure: true,
      });
    }
  }

  async storeImage(file: Express.Multer.File | undefined, folder: UploadFolder, ownerId: string): Promise<StoredFile> {
    if (!file) throw new BadRequestException('No file uploaded (field name must be "file")');
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequestException('Image must be 5 MB or smaller');
    const ext = sniffImage(file.buffer);
    if (!ext) throw new BadRequestException('Only JPG, PNG or WEBP images are allowed');

    if (this.cfg.cloudinary.enabled) {
      const res = await new Promise<any>((resolve, reject) => {
        cloudinary.uploader
          .upload_stream({ folder: `kickoff/${folder}`, resource_type: 'image', public_id: `${ownerId}-${randomUUID()}` }, (err, r) =>
            err ? reject(err) : resolve(r),
          )
          .end(file.buffer);
      }).catch((err) => {
        this.logger.error(`Cloudinary upload failed: ${err?.message}`);
        throw new BadRequestException('Upload failed, please try again');
      });
      return { url: res.secure_url, key: res.public_id };
    }

    if (this.cfg.isProduction) throw new BadRequestException('File storage is not configured');
    const dir = join(process.cwd(), 'uploads', folder);
    await mkdir(dir, { recursive: true });
    const name = `${ownerId}-${randomUUID()}.${ext}`;
    await writeFile(join(dir, name), file.buffer);
    return { url: `${this.cfg.backendUrl}/uploads/${folder}/${name}`, key: `${folder}/${name}` };
  }
}

class UploadQuery {
  @IsOptional() @IsIn(FOLDERS) folder: UploadFolder = 'posts';
}

@ApiTags('uploads')
@ApiBearerAuth()
@Controller({ path: 'uploads', version: '1' })
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('image')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(@CurrentUser() user: JwtUser, @UploadedFile() file: Express.Multer.File, @Query() q: UploadQuery) {
    return this.uploads.storeImage(file, q.folder, user.sub);
  }
}

@Global()
@Module({ controllers: [UploadsController], providers: [UploadsService], exports: [UploadsService] })
export class UploadsModule {}
