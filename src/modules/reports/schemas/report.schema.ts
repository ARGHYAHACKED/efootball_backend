import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { ReportStatus } from '@kickoff/shared';
import { REPORT_STATUSES, REPORT_TARGETS } from '../../../common/utils/enums.js';

export type ReportDocument = HydratedDocument<Report>;

@Schema({ timestamps: true, collection: 'reports' })
export class Report {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) reporter: Types.ObjectId;
  @Prop({ type: String, enum: REPORT_TARGETS, required: true }) targetType: string;
  @Prop({ type: SchemaTypes.ObjectId, required: true }) targetId: Types.ObjectId;
  /** Owner of the reported content (for user-level actions). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) targetUser?: Types.ObjectId;
  @Prop({ required: true, maxlength: 100 }) reason: string;
  @Prop({ maxlength: 1000 }) details?: string;
  @Prop({ type: String, enum: REPORT_STATUSES, default: ReportStatus.OPEN, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) reviewedBy?: Types.ObjectId;
  @Prop() actionTaken?: string;
  @Prop() reviewedAt?: Date;
  createdAt: Date;
}
export const ReportSchema = SchemaFactory.createForClass(Report);
ReportSchema.index({ reporter: 1, targetType: 1, targetId: 1 }, { unique: true, partialFilterExpression: { status: ReportStatus.OPEN } });
ReportSchema.index({ status: 1, createdAt: -1 });
