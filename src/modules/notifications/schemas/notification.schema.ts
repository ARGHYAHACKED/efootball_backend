import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { NOTIFICATION_TYPES } from '../../../common/utils/enums.js';

export type NotificationDocument = HydratedDocument<Notification>;

@Schema({ timestamps: true, collection: 'notifications' })
export class Notification {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
  @Prop({ type: String, enum: NOTIFICATION_TYPES, required: true }) type: string;
  @Prop({ required: true, maxlength: 200 }) title: string;
  @Prop({ maxlength: 1000, default: '' }) body: string;
  /** In-app path to open when clicked, e.g. /app/rooms/<id>. */
  @Prop() link?: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) actor?: Types.ObjectId;
  @Prop({ type: Object }) data?: Record<string, unknown>;
  @Prop({ default: false }) read: boolean;
  createdAt: Date;
}
export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.index({ user: 1, createdAt: -1 });
NotificationSchema.index({ user: 1, read: 1 });
NotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 180 });
