import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { PlatformSettings, type PlatformSettingsDocument } from './schemas/platform-settings.schema.js';
import type { AppConfig } from '../../config/configuration.js';

@Injectable()
export class SettingsService {
  private cache?: { value: PlatformSettings; at: number };

  constructor(
    @InjectModel(PlatformSettings.name) private readonly model: Model<PlatformSettingsDocument>,
    private readonly config: ConfigService,
  ) {}

  async get(): Promise<PlatformSettings> {
    if (this.cache && Date.now() - this.cache.at < 10_000) return this.cache.value;
    const doc = await this.model
      .findOneAndUpdate({ key: 'global' }, { $setOnInsert: { key: 'global' } }, { upsert: true, returnDocument: 'after' })
      .lean();
    this.cache = { value: doc as PlatformSettings, at: Date.now() };
    return doc as PlatformSettings;
  }

  async update(patch: Partial<PlatformSettings>, actorId: string): Promise<PlatformSettings> {
    const doc = await this.model
      .findOneAndUpdate(
        { key: 'global' },
        { $set: { ...patch, updatedBy: new Types.ObjectId(actorId) } },
        { upsert: true, returnDocument: 'after', runValidators: true },
      )
      .lean();
    this.cache = undefined;
    return doc as PlatformSettings;
  }

  /** Which external services are configured via env (no secrets exposed). */
  integrations() {
    const app = this.config.getOrThrow<AppConfig>('app');
    const mask = (v?: string) => (v ? `${v.slice(0, 8)}…${v.slice(-4)}` : null);
    return {
      razorpay: {
        configured: app.razorpay.enabled,
        keyId: mask(app.razorpay.keyId),
        mode: app.razorpay.keyId?.startsWith('rzp_live') ? 'live' : app.razorpay.keyId ? 'test' : null,
        webhookConfigured: Boolean(app.razorpay.webhookSecret),
      },
      google: { configured: app.google.enabled },
      cloudinary: { configured: app.cloudinary.enabled },
      email: { configured: app.email.enabled, host: app.email.host ?? null },
      redis: { configured: Boolean(app.redisUrl) },
      database: { atlas: Boolean(app.mongodbUri) },
    };
  }

  /** Public-safe subset for the frontend. */
  async publicSettings() {
    const s = await this.get();
    const app = this.config.getOrThrow<AppConfig>('app');
    return {
      platformName: s.platformName,
      maintenanceMode: s.maintenanceMode,
      maintenanceMessage: s.maintenanceMessage,
      registrationsEnabled: s.registrationsEnabled,
      paymentsAvailable: s.paymentsEnabled && app.razorpay.enabled,
      razorpayKeyId: app.razorpay.enabled ? app.razorpay.keyId : null,
      googleClientId: app.google.enabled ? app.google.clientId : null,
      supportEmail: s.supportEmail,
    };
  }
}
