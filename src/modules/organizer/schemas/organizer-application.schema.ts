import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { ApplicationStatus } from '@kickoff/shared';
import { APPLICATION_STATUSES } from '../../../common/utils/enums.js';

export type OrganizerApplicationDocument = HydratedDocument<OrganizerApplication>;

@Schema({ timestamps: true, collection: 'organizerApplications' })
export class OrganizerApplication {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
  @Prop({ required: true, maxlength: 100 }) organizationName: string;
  @Prop({ required: true, maxlength: 2000 }) experience: string;
  @Prop({ maxlength: 300 }) socialLinks?: string;
  @Prop({ required: true }) contactPhone: string;
  @Prop({ type: String, enum: APPLICATION_STATUSES, default: ApplicationStatus.PENDING, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) reviewedBy?: Types.ObjectId;
  @Prop() reviewNote?: string;
  @Prop() reviewedAt?: Date;
  createdAt: Date;
}
export const OrganizerApplicationSchema = SchemaFactory.createForClass(OrganizerApplication);
OrganizerApplicationSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { status: ApplicationStatus.PENDING } });
