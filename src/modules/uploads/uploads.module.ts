import {
  BadRequestException, Controller, Get, Global, Injectable, Logger, Module, NotFoundException, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types, type Model } from 'mongoose';
import type { Request, Response } from 'express';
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
import { CurrentUser, Public, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';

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

/**
 * The API's public origin as seen by this request. trust proxy is on, so the protocol is https behind
 * Render, and the Vercel proxy forwards with the backend's own Host header.
 */
export function publicBaseOf(req: Request): string | undefined {
  const host = req.get('host');
  return host && /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? `${req.protocol}://${host}` : undefined;
}

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

/**
 * Images kept in MongoDB when Cloudinary is not configured in production. Render's disk is
 * wiped on every deploy, so this keeps uploads working (Cloudinary is still recommended).
 */
@Schema({ collection: 'stored_images', timestamps: { createdAt: true, updatedAt: false } })
export class StoredImage {
  @Prop({ type: Buffer, required: true }) data: Buffer;
  @Prop({ required: true }) contentType: string;
  @Prop({ required: true }) size: number;
  @Prop({ required: true }) folder: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', index: true }) owner: Types.ObjectId;
}
export const StoredImageSchema = SchemaFactory.createForClass(StoredImage);

@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly cfg: AppConfig;

  constructor(config: ConfigService, @InjectModel(StoredImage.name) private readonly images: Model<StoredImage>) {
    this.cfg = config.getOrThrow<AppConfig>('app');
    if (this.cfg.isProduction && !this.cfg.cloudinary.enabled) {
      this.logger.warn('Cloudinary not configured: storing uploaded images in MongoDB');
    }
    if (this.cfg.cloudinary.enabled) {
      cloudinary.config({
        cloud_name: this.cfg.cloudinary.cloudName,
        api_key: this.cfg.cloudinary.apiKey,
        api_secret: this.cfg.cloudinary.apiSecret,
        secure: true,
      });
    }
  }

  /**
   * `publicBase` is the API's own public origin as seen in the upload request (e.g. https://x.onrender.com),
   * so stored-image links work even if BACKEND_URL is missing or mistyped.
   */
  async storeImage(file: Express.Multer.File | undefined, folder: UploadFolder, ownerId: string, publicBase?: string): Promise<StoredFile> {
    if (!file) throw new BadRequestException('No file uploaded (field name must be "file")');
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequestException('Image must be 5 MB or smaller');
    const ext = sniffImage(file.buffer);
    if (!ext) throw new BadRequestException('Only JPG, PNG or WEBP images are allowed');

    if (this.cfg.cloudinary.enabled) {
      const res = await new Promise<any>((resolve, reject) => {
        cloudinary.uploader
          .upload_stream({ folder: `efootball/users/${ownerId}/${folder}`, asset_folder: `efootball/users/${ownerId}/${folder}`, resource_type: 'image', public_id: randomUUID() }, (err, r) =>
            err ? reject(err) : resolve(r),
          )
          .end(file.buffer);
      }).catch((err) => {
        this.logger.error(`Cloudinary upload failed: ${err?.message}`);
        throw new BadRequestException('Upload failed, please try again');
      });
      return { url: res.secure_url, key: res.public_id };
    }

    if (this.cfg.isProduction) {
      const doc = await this.images.create({ data: file.buffer, contentType: MIME[ext], size: file.size, folder, owner: new Types.ObjectId(ownerId) });
      return { url: `${publicBase ?? this.cfg.backendUrl}/api/v1/uploads/files/${doc._id}`, key: `db/${doc._id}` };
    }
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
  constructor(private readonly uploads: UploadsService, @InjectModel(StoredImage.name) private readonly images: Model<StoredImage>) {}

  /** Serves an image stored in MongoDB. Ids are random, and the content never changes. */
  @Public()
  @Get('files/:id')
  async file(@Param('id', ParseObjectIdPipe) id: string, @Res() res: Response) {
    const img = await this.images.findById(id).select('data contentType').lean();
    if (!img) throw new NotFoundException('Image not found');
    res.set({ 'Content-Type': img.contentType, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from((img.data as any).buffer ?? img.data));
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('image')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(@CurrentUser() user: JwtUser, @UploadedFile() file: Express.Multer.File, @Query() q: UploadQuery, @Req() req: Request) {
    return this.uploads.storeImage(file, q.folder, user.sub, publicBaseOf(req));
  }
}

@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: StoredImage.name, schema: StoredImageSchema }])],
  controllers: [UploadsController],
  providers: [UploadsService],
  exports: [UploadsService],
})
export class UploadsModule {}
