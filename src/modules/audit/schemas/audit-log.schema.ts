import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';

export type AuditLogDocument = HydratedDocument<AuditLog>;

/** Append-only record of security, administrative and financial actions. */
@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: 'auditLogs' })
export class AuditLog {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', index: true }) actor?: Types.ObjectId;
  @Prop() actorRole?: string;
  @Prop({ required: true, index: true }) action: string;
  @Prop() targetType?: string;
  @Prop({ type: SchemaTypes.ObjectId }) targetId?: Types.ObjectId;
  @Prop({ type: Object }) metadata?: Record<string, unknown>;
  @Prop() ip?: string;
  @Prop() userAgent?: string;
  /** 'info' | 'warning' | 'critical' */
  @Prop({ default: 'info', index: true }) severity: string;
  createdAt: Date;
}
export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
AuditLogSchema.index({ createdAt: -1 });
AuditLogSchema.index({ targetType: 1, targetId: 1 });
