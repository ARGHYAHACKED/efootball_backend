import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';

export type PlatformSettingsDocument = HydratedDocument<PlatformSettings>;

/**
 * Singleton document (key = 'global'). Gateway *secrets* never live here:
 * they come from environment variables. This holds toggles and business rules.
 */
@Schema({ timestamps: true, collection: 'platformSettings' })
export class PlatformSettings {
  @Prop({ required: true, unique: true, default: 'global' }) key: string;
  @Prop({ default: 'KickOff Arena' }) platformName: string;
  @Prop({ default: 10, min: 0, max: 50 }) commissionPercent: number;
  @Prop({ default: true }) paymentsEnabled: boolean;
  @Prop({ default: true }) registrationsEnabled: boolean;
  @Prop({ default: true }) tournamentApprovalRequired: boolean;
  @Prop({ default: false }) maintenanceMode: boolean;
  @Prop({ default: '' }) maintenanceMessage: string;
  @Prop({ default: 32, min: 8, max: 64 }) eloKFactor: number;
  @Prop({ default: 24, min: 1, max: 168 }) resultConfirmationHours: number;
  @Prop({ default: 5, min: 1, max: 10 }) maxOpenRoomsPerUser: number;
  /** A room nobody has joined closes by itself after this many hours. */
  @Prop({ default: 5, min: 1, max: 48 }) roomOpenHours: number;
  @Prop({ default: 'support@kickoffarena.in' }) supportEmail: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) updatedBy?: Types.ObjectId;
}
export const PlatformSettingsSchema = SchemaFactory.createForClass(PlatformSettings);
