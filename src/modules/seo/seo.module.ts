import { createSign } from 'node:crypto';
import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, Logger, Module, NotFoundException,
  OnApplicationBootstrap, Param, Post, Query, ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { HydratedDocument, Model } from 'mongoose';
import { Role } from '@kickoff/shared';
import { Roles } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';

/* ------------------------------------------------------------------ */
/* Storage: keywords you want to rank for, and a daily position log.  */
/* ------------------------------------------------------------------ */

@Schema({ collection: 'seo_keywords', timestamps: true })
export class SeoKeyword {
  @Prop({ required: true, unique: true }) keyword: string;
  @Prop({ default: 0 }) order: number;
}
export type SeoKeywordDocument = HydratedDocument<SeoKeyword>;
export const SeoKeywordSchema = SchemaFactory.createForClass(SeoKeyword);

@Schema({ collection: 'seo_snapshots', timestamps: { createdAt: true, updatedAt: false } })
export class SeoSnapshot {
  @Prop({ required: true }) date: string; // YYYY-MM-DD (end of the 7-day window)
  @Prop({ required: true }) keyword: string;
  @Prop() position?: number;
  @Prop({ default: 0 }) clicks: number;
  @Prop({ default: 0 }) impressions: number;
}
export type SeoSnapshotDocument = HydratedDocument<SeoSnapshot>;
export const SeoSnapshotSchema = SchemaFactory.createForClass(SeoSnapshot);
SeoSnapshotSchema.index({ keyword: 1, date: -1 }, { unique: true });

/** Starting list: the ten keywords the site's content was written for. */
export const DEFAULT_KEYWORDS = [
  'efootball tournament india',
  'efootball tournament',
  'free efootball tournament',
  'efootball mobile tournament',
  'efootball 1v1 tournament',
  'efootball leaderboard india',
  'efootball elo',
  'efootball tournament registration',
  'efootball tips for beginners',
  'best efootball formation',
];

class RangeQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(480) days = 28;
}
class KeywordDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : value))
  @IsString() @MinLength(2) @MaxLength(80) keyword: string;
}

/* ------------------------------------------------------------------ */
/* Google Search Console API (service account, no extra dependencies) */
/* ------------------------------------------------------------------ */

interface GscRow { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }

function gscConfig() {
  const siteUrl = process.env.GSC_SITE_URL?.trim();
  const clientEmail = process.env.GSC_CLIENT_EMAIL?.trim();
  const privateKey = process.env.GSC_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  return siteUrl && clientEmail && privateKey ? { siteUrl, clientEmail, privateKey } : null;
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const isoDay = (offsetDays: number) => new Date(Date.now() - offsetDays * 86_400_000).toISOString().slice(0, 10);

@Injectable()
export class SeoService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Seo');
  private token?: { value: string; expires: number };
  private tokenRequest?: Promise<string>;
  private cache = new Map<string, { at: number; data: unknown }>();

  constructor(
    @InjectModel(SeoKeyword.name) private readonly keywords: Model<SeoKeywordDocument>,
    @InjectModel(SeoSnapshot.name) private readonly snapshots: Model<SeoSnapshotDocument>,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      if (!(await this.keywords.estimatedDocumentCount())) {
        await this.keywords.insertMany(DEFAULT_KEYWORDS.map((keyword, order) => ({ keyword, order })), { ordered: false });
      }
    } catch (err) {
      this.logger.warn(`Keyword seed skipped: ${(err as Error).message}`);
    }
  }

  status() {
    const c = gscConfig();
    return { configured: Boolean(c), siteUrl: c?.siteUrl ?? null, serviceAccount: c?.clientEmail ?? null };
  }

  private async accessToken() {
    if (!gscConfig()) throw new ServiceUnavailableException('Google Search Console is not connected');
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    // Parallel queries share one sign-in.
    this.tokenRequest ??= this.fetchToken().finally(() => (this.tokenRequest = undefined));
    return this.tokenRequest;
  }

  private async fetchToken() {
    const c = gscConfig()!;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
      iss: c.clientEmail, scope: 'https://www.googleapis.com/auth/webmasters.readonly',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    }));
    let signature: string;
    try {
      signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(c.privateKey, 'base64url');
    } catch {
      throw new ServiceUnavailableException('GSC_PRIVATE_KEY is not a valid private key. Paste the private_key value from the JSON key file.');
    }
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) throw new ServiceUnavailableException(`Google sign-in failed: ${body.error_description ?? res.status}`);
    this.token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async query(body: Record<string, unknown>): Promise<GscRow[]> {
    const c = gscConfig()!;
    const key = JSON.stringify(body);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 15 * 60_000) return hit.data as GscRow[];
    const token = await this.accessToken();
    const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(c.siteUrl)}/searchAnalytics/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: key,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { rows?: GscRow[]; error?: { message?: string } };
    if (res.status === 403) {
      throw new ServiceUnavailableException(`Google refused access. In Search Console → Settings → Users and permissions, add ${c.clientEmail} for ${c.siteUrl}.`);
    }
    if (!res.ok) throw new ServiceUnavailableException(`Search Console error: ${json.error?.message ?? res.status}`);
    const rows = json.rows ?? [];
    this.cache.set(key, { at: Date.now(), data: rows });
    return rows;
  }

  /** Search Console data lags 2-3 days, so windows end 2 days ago. */
  private window(days: number) {
    return { startDate: isoDay(days + 1), endDate: isoDay(2) };
  }

  /** Position of each tracked keyword: exact query if Google has it, otherwise the impression-weighted average of queries containing it. */
  private rank(keyword: string, rows: GscRow[]) {
    const exact = rows.find((r) => r.keys?.[0] === keyword);
    if (exact) return { match: 'exact' as const, position: exact.position, clicks: exact.clicks, impressions: exact.impressions, ctr: exact.ctr, variants: 1 };
    const words = keyword.split(' ');
    const related = rows.filter((r) => words.every((w) => r.keys?.[0]?.includes(w)));
    if (!related.length) return { match: 'none' as const, position: null, clicks: 0, impressions: 0, ctr: 0, variants: 0 };
    const impressions = related.reduce((a, r) => a + r.impressions, 0);
    const clicks = related.reduce((a, r) => a + r.clicks, 0);
    const position = impressions ? related.reduce((a, r) => a + r.position * r.impressions, 0) / impressions : null;
    return { match: 'related' as const, position, clicks, impressions, ctr: impressions ? clicks / impressions : 0, variants: related.length };
  }

  async overview(days: number) {
    const w = this.window(days);
    const [totalsRows, daily, queries, pages, countries, devices, allQueries, tracked] = await Promise.all([
      this.query({ ...w }),
      this.query({ ...w, dimensions: ['date'] }),
      this.query({ ...w, dimensions: ['query'], rowLimit: 50 }),
      this.query({ ...w, dimensions: ['page'], rowLimit: 25 }),
      this.query({ ...w, dimensions: ['country'], rowLimit: 10 }),
      this.query({ ...w, dimensions: ['device'] }),
      this.query({ ...w, dimensions: ['query'], rowLimit: 5000 }),
      this.keywords.find().sort({ order: 1, createdAt: 1 }).lean(),
    ]);
    const t = totalsRows[0] ?? { clicks: 0, impressions: 0, ctr: 0, position: 0 };

    const prevDate = isoDay(9);
    const prev = await this.snapshots.find({ date: { $lte: prevDate } }).sort({ date: -1 }).lean();
    const prevByKw = new Map<string, number | undefined>();
    for (const s of prev) if (!prevByKw.has(s.keyword)) prevByKw.set(s.keyword, s.position);

    return {
      ...this.status(),
      range: w,
      totals: { clicks: t.clicks, impressions: t.impressions, ctr: t.ctr, position: t.impressions ? t.position : null },
      daily: daily.map((r) => ({ date: r.keys?.[0] ?? '', clicks: r.clicks, impressions: r.impressions, position: r.position })),
      keywords: tracked.map((k) => {
        const r = this.rank(k.keyword, allQueries);
        const before = prevByKw.get(k.keyword);
        return { _id: k._id, keyword: k.keyword, ...r, change: r.position != null && before != null ? before - r.position : null };
      }),
      queries: queries.map((r) => ({ query: r.keys?.[0] ?? '', clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })),
      pages: pages.map((r) => ({ page: r.keys?.[0] ?? '', clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })),
      countries: countries.map((r) => ({ country: r.keys?.[0] ?? '', clicks: r.clicks, impressions: r.impressions })),
      devices: devices.map((r) => ({ device: r.keys?.[0] ?? '', clicks: r.clicks, impressions: r.impressions })),
    };
  }

  listKeywords() {
    return this.keywords.find().sort({ order: 1, createdAt: 1 }).lean();
  }

  async addKeyword(keyword: string) {
    if ((await this.keywords.countDocuments()) >= 50) throw new BadRequestException('You can track up to 50 keywords');
    if (await this.keywords.exists({ keyword })) throw new ConflictException('Already tracking this keyword');
    const last = await this.keywords.findOne().sort({ order: -1 }).lean();
    return this.keywords.create({ keyword, order: (last?.order ?? -1) + 1 });
  }

  async removeKeyword(id: string) {
    const k = await this.keywords.findByIdAndDelete(id);
    if (!k) throw new NotFoundException('Keyword not found');
    return { ok: true };
  }

  /** Daily position log for tracked keywords (7-day window), so the dashboard can show movement. */
  @Cron('0 30 4 * * *') // 10:00 IST
  async snapshot() {
    if (!gscConfig()) return;
    try {
      const w = this.window(7);
      const rows = await this.query({ ...w, dimensions: ['query'], rowLimit: 5000 });
      const kws = await this.keywords.find().lean();
      for (const k of kws) {
        const r = this.rank(k.keyword, rows);
        await this.snapshots.updateOne(
          { keyword: k.keyword, date: w.endDate },
          { $set: { position: r.position ?? undefined, clicks: r.clicks, impressions: r.impressions } },
          { upsert: true },
        );
      }
    } catch (err) {
      this.logger.warn(`Snapshot skipped: ${(err as Error).message}`);
    }
  }
}

@ApiTags('seo')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller({ path: 'seo', version: '1' })
export class SeoController {
  constructor(private readonly service: SeoService) {}

  @Get('status') status() { return this.service.status(); }
  @Get('overview') overview(@Query() q: RangeQuery) { return this.service.overview(q.days); }
  @Get('keywords') keywords() { return this.service.listKeywords(); }
  @Post('keywords') add(@Body() dto: KeywordDto) { return this.service.addKeyword(dto.keyword); }
  @Delete('keywords/:id') remove(@Param('id', ParseObjectIdPipe) id: string) { return this.service.removeKeyword(id); }
}

@Module({
  imports: [MongooseModule.forFeature([{ name: SeoKeyword.name, schema: SeoKeywordSchema }, { name: SeoSnapshot.name, schema: SeoSnapshotSchema }])],
  controllers: [SeoController],
  providers: [SeoService],
})
export class SeoModule {}
