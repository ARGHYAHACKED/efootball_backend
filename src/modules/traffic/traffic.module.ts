import { Body, Controller, Get, HttpCode, Injectable, Module, Post, Query, Req } from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import type { HydratedDocument, Model } from 'mongoose';
import { Role } from '@kickoff/shared';
import { Public, Roles } from '../../common/decorators/auth.decorators.js';

/**
 * Anonymous page-view analytics for the public site. No IP addresses or account ids are stored:
 * a visitor is a random id kept in the browser, location comes from the hosting edge (country/region/city),
 * and IP addresses are stored only in masked form (last part removed), so they do not identify a person.
 */
@Schema({ collection: 'site_visits', timestamps: { createdAt: true, updatedAt: false } })
export class SiteVisit {
  @Prop({ required: true, index: true }) visitorId: string;
  @Prop({ required: true }) sessionId: string;
  @Prop({ required: true }) path: string;
  /** First page of a session: carries the traffic source. */
  @Prop({ default: false }) landing: boolean;
  @Prop({ default: false }) newVisitor: boolean;
  @Prop() channel?: string;
  @Prop() source?: string;
  @Prop() referrerHost?: string;
  @Prop() utmSource?: string;
  @Prop() utmMedium?: string;
  @Prop() utmCampaign?: string;
  @Prop() country?: string;
  @Prop() region?: string;
  @Prop() city?: string;
  @Prop() device?: string;
  @Prop() os?: string;
  @Prop() browser?: string;
  /** Masked IP, e.g. 49.36.12.xxx: shows the network, never the exact address. */
  @Prop() ipMasked?: string;
  createdAt: Date;
}
export type SiteVisitDocument = HydratedDocument<SiteVisit>;
export const SiteVisitSchema = SchemaFactory.createForClass(SiteVisit);
SiteVisitSchema.index({ createdAt: -1 });
SiteVisitSchema.index({ sessionId: 1 });
// Keep roughly 13 months of history.
SiteVisitSchema.index({ createdAt: 1 }, { expireAfterSeconds: 400 * 86_400, name: 'ttl_createdAt' });

const trim = (max: number) => ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined);

class CollectDto {
  @Matches(/^[A-Za-z0-9-]{8,64}$/) visitorId: string;
  @Matches(/^[A-Za-z0-9-]{8,64}$/) sessionId: string;
  @Transform(trim(300)) @IsString() @Matches(/^\//) path: string;
  @IsOptional() @IsBoolean() landing?: boolean;
  @IsOptional() @IsBoolean() newVisitor?: boolean;
  @IsOptional() @Transform(trim(500)) @IsString() referrer?: string;
  @IsOptional() @Transform(trim(100)) @IsString() utmSource?: string;
  @IsOptional() @Transform(trim(100)) @IsString() utmMedium?: string;
  @IsOptional() @Transform(trim(150)) @IsString() utmCampaign?: string;
  @IsOptional() @Transform(trim(2)) @Matches(/^[A-Z]{2}$/) country?: string;
  @IsOptional() @Transform(trim(80)) @IsString() @MaxLength(80) region?: string;
  @IsOptional() @Transform(trim(80)) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim(50)) @IsString() siteHost?: string;
  /** Raw or already-masked client IP from the edge; only the masked form is ever stored. */
  @IsOptional() @Transform(trim(64)) @IsString() ip?: string;
}

class RecentQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit = 50;
}

/** 49.36.12.201 -> 49.36.12.xxx ; 2401:4900:1c2a:9f3e:: -> 2401:4900:1c2a:xxxx. Anything else is dropped. */
export function maskIp(raw?: string) {
  const ip = raw?.split(',')[0].trim().replace(/^::ffff:/i, '');
  if (!ip) return undefined;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}|xxx)$/);
  if (v4) return v4.slice(1, 4).every((o) => Number(o) <= 255) ? `${v4[1]}.${v4[2]}.${v4[3]}.xxx` : undefined;
  if (/^[0-9a-f:]+$/i.test(ip) && ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean).slice(0, 3);
    return groups.length ? `${groups.join(':')}:xxxx`.toLowerCase() : undefined;
  }
  return undefined;
}

export function osOf(ua: string) {
  if (/iphone|ipod/i.test(ua)) return 'iOS (iPhone)';
  if (/ipad/i.test(ua)) return 'iPadOS';
  if (/android/i.test(ua)) return 'Android';
  if (/cros/i.test(ua)) return 'ChromeOS';
  if (/mac os x|macintosh/i.test(ua)) return 'macOS';
  if (/windows/i.test(ua)) return 'Windows';
  if (/linux/i.test(ua)) return 'Linux';
  return 'Other';
}

export function browserOf(ua: string) {
  if (/edg\//i.test(ua)) return 'Edge';
  if (/opr\/|opera/i.test(ua)) return 'Opera';
  if (/samsungbrowser/i.test(ua)) return 'Samsung Internet';
  if (/ucbrowser/i.test(ua)) return 'UC Browser';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (/crios|chrome/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua)) return 'Safari';
  return 'Other';
}

class RangeQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days = 30;
}

const BOT_RE = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|whatsapp|telegrambot|discordbot|preview|headless|lighthouse|pagespeed|curl|wget|python|axios|node-fetch|go-http/i;

const AI: [RegExp, string][] = [
  [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, 'ChatGPT'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  [/(^|\.)claude\.ai$/, 'Claude'],
  [/^gemini\.google\.com$|^bard\.google\.com$/, 'Gemini'],
  [/^copilot\.microsoft\.com$/, 'Copilot'],
  [/(^|\.)meta\.ai$/, 'Meta AI'],
  [/(^|\.)deepseek\.com$/, 'DeepSeek'],
  [/(^|\.)you\.com$/, 'You.com'],
];
const SEARCH: [RegExp, string][] = [
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo'],
  [/(^|\.)yandex\.[a-z.]+$/, 'Yandex'],
  [/(^|\.)ecosia\.org$/, 'Ecosia'],
  [/(^|\.)baidu\.com$/, 'Baidu'],
  [/(^|\.)brave\.com$/, 'Brave Search'],
];
const SOCIAL: [RegExp, string][] = [
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$|^fb\.me$/, 'Facebook'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube'],
  [/^t\.co$|(^|\.)twitter\.com$|(^|\.)x\.com$/, 'X (Twitter)'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)whatsapp\.com$|^wa\.me$/, 'WhatsApp'],
  [/^t\.me$|(^|\.)telegram\.org$/, 'Telegram'],
  [/(^|\.)discord\.com$|(^|\.)discord\.gg$/, 'Discord'],
  [/(^|\.)linkedin\.com$|^lnkd\.in$/, 'LinkedIn'],
  [/(^|\.)threads\.net$/, 'Threads'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'],
  [/(^|\.)snapchat\.com$/, 'Snapchat'],
];

const match = (host: string, list: [RegExp, string][]) => list.find(([re]) => re.test(host))?.[1];

/** Turn a referrer + UTM tags into a channel and a human-readable source. */
export function classify(referrer: string | undefined, utmSource?: string, utmMedium?: string, siteHost?: string) {
  let host: string | undefined;
  try {
    host = referrer ? new URL(referrer).hostname.toLowerCase().replace(/^www\./, '') : undefined;
  } catch {
    host = undefined;
  }
  if (host && siteHost && host === siteHost.toLowerCase().replace(/^www\./, '')) host = undefined;
  const utm = utmSource?.toLowerCase().replace(/^www\./, '');
  const probe = utm ?? host;
  if (probe) {
    const ai = match(probe, AI) ?? (utm && /chatgpt|openai|perplexity|claude|gemini|copilot/.test(utm) ? utmSource : undefined);
    if (ai) return { channel: 'AI assistants', source: ai, host };
    const search = match(probe, SEARCH);
    if (search) return { channel: utmMedium && /cpc|paid|ads?/i.test(utmMedium) ? 'Paid search' : 'Search engines', source: search, host };
    const social = match(probe, SOCIAL);
    if (social) return { channel: 'Social', source: social, host };
  }
  if (utmSource || utmMedium) return { channel: 'Campaigns', source: utmSource ?? utmMedium!, host };
  if (host) return { channel: 'Referral', source: host, host };
  return { channel: 'Direct', source: 'Direct', host };
}

function deviceOf(ua: string) {
  if (/ipad|tablet|(android(?!.*mobile))/i.test(ua)) return 'Tablet';
  if (/mobi|iphone|android/i.test(ua)) return 'Mobile';
  return 'Desktop';
}

const istDay = { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } };

@Injectable()
export class TrafficService {
  constructor(@InjectModel(SiteVisit.name) private readonly visits: Model<SiteVisitDocument>) {}

  async collect(dto: CollectDto, userAgent: string) {
    if (!userAgent || BOT_RE.test(userAgent)) return;
    const path = dto.path.split(/[?#]/)[0].slice(0, 200) || '/';
    const doc: Partial<SiteVisit> = {
      visitorId: dto.visitorId,
      sessionId: dto.sessionId,
      path,
      landing: Boolean(dto.landing),
      newVisitor: Boolean(dto.newVisitor),
      country: dto.country,
      region: dto.region,
      city: dto.city,
      device: deviceOf(userAgent),
      os: osOf(userAgent),
      browser: browserOf(userAgent),
      ipMasked: maskIp(dto.ip),
    };
    if (dto.landing) {
      const c = classify(dto.referrer, dto.utmSource, dto.utmMedium, dto.siteHost);
      Object.assign(doc, { channel: c.channel, source: c.source, referrerHost: c.host, utmSource: dto.utmSource, utmMedium: dto.utmMedium, utmCampaign: dto.utmCampaign });
    }
    await this.visits.create(doc);
  }

  async overview(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const all = { createdAt: { $gte: since } };
    const landings = { ...all, landing: true };
    const top = (field: string, filter: object, limit = 12, count: 'sessions' | 'views' = 'sessions') =>
      this.visits.aggregate<{ label: string; value: number; visitors: number }>([
        { $match: { $and: [filter, { [field]: { $nin: [null, ''] } }] } },
        { $group: { _id: `$${field}`, value: { $sum: 1 }, v: { $addToSet: '$visitorId' } } },
        { $project: { _id: 0, label: '$_id', value: 1, visitors: { $size: '$v' } } },
        { $sort: { value: -1 } },
        { $limit: limit },
      ]).then((rows) => rows.map((r) => ({ ...r, kind: count })));

    const [totals, daily, channels, sources, referrers, landingPages, topPages, countries, cities, devices, campaigns, blog, live, oses, browsers] = await Promise.all([
      this.visits.aggregate([
        { $match: all },
        { $group: { _id: null, views: { $sum: 1 }, visitors: { $addToSet: '$visitorId' }, sessions: { $addToSet: '$sessionId' }, fresh: { $addToSet: { $cond: ['$newVisitor', '$visitorId', '$$REMOVE'] } } } },
        { $project: { _id: 0, views: 1, visitors: { $size: '$visitors' }, sessions: { $size: '$sessions' }, newVisitors: { $size: '$fresh' } } },
      ]),
      this.visits.aggregate([
        { $match: all },
        { $group: { _id: istDay, views: { $sum: 1 }, v: { $addToSet: '$visitorId' } } },
        { $project: { _id: 1, views: 1, visitors: { $size: '$v' } } },
      ]),
      top('channel', landings, 10),
      top('source', landings, 15),
      top('referrerHost', landings, 15),
      top('path', landings, 15),
      top('path', all, 15, 'views'),
      top('country', landings, 15),
      top('city', landings, 15),
      top('device', landings, 5),
      top('utmCampaign', landings, 10),
      top('path', { ...all, path: /^\/blog\/./ }, 15, 'views'),
      this.visits.distinct('visitorId', { createdAt: { $gte: new Date(Date.now() - 5 * 60_000) } }),
      top('os', landings, 8),
      top('browser', landings, 8),
    ]);

    const byDay = new Map(daily.map((d: { _id: string; views: number; visitors: number }) => [d._id, d]));
    const series: { date: string; views: number; visitors: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const row = byDay.get(d) as { views: number; visitors: number } | undefined;
      series.push({ date: d, views: row?.views ?? 0, visitors: row?.visitors ?? 0 });
    }
    const t = totals[0] ?? { views: 0, visitors: 0, sessions: 0, newVisitors: 0 };
    return {
      days,
      totals: { ...t, liveVisitors: live.length, pagesPerSession: t.sessions ? Math.round((t.views / t.sessions) * 10) / 10 : 0 },
      daily: series,
      channels, sources, referrers, landingPages, topPages, countries, cities, devices, campaigns, blog, oses, browsers,
    };
  }

  /** Latest visits (one row per session) with what each visitor did. */
  recent(limit: number) {
    return this.visits.aggregate([
      { $match: { landing: true } },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      { $lookup: { from: 'site_visits', localField: 'sessionId', foreignField: 'sessionId', as: 'pages', pipeline: [{ $project: { path: 1, createdAt: 1, _id: 0 } }, { $sort: { createdAt: 1 } }] } },
      {
        $project: {
          _id: 1, createdAt: 1, path: 1, channel: 1, source: 1, referrerHost: 1, utmCampaign: 1, newVisitor: 1,
          country: 1, region: 1, city: 1, device: 1, os: 1, browser: 1, ipMasked: 1,
          pageCount: { $size: '$pages' },
          pages: { $slice: ['$pages.path', 20] },
          lastSeen: { $max: '$pages.createdAt' },
        },
      },
    ]);
  }
}

@ApiTags('traffic')
@Controller({ path: 'traffic', version: '1' })
export class TrafficController {
  constructor(private readonly service: TrafficService) {}

  /** Called by the main site's /collect route. Never fails loudly: analytics must not break pages. */
  @Public() @SkipThrottle() @HttpCode(204) @Post('collect')
  async collect(@Body() dto: CollectDto, @Req() req: Request) {
    await this.service.collect(dto, String(req.headers['user-agent'] ?? '')).catch(() => undefined);
  }

  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Get('overview')
  overview(@Query() q: RangeQuery) {
    return this.service.overview(q.days);
  }

  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Get('recent')
  recent(@Query() q: RecentQuery) {
    return this.service.recent(q.limit);
  }
}

@Module({
  imports: [MongooseModule.forFeature([{ name: SiteVisit.name, schema: SiteVisitSchema }])],
  controllers: [TrafficController],
  providers: [TrafficService],
})
export class TrafficModule {}
