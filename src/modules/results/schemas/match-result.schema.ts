import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { ResultStatus } from '@kickoff/shared';
import { RESULT_STATUSES } from '../../../common/utils/enums.js';

export type MatchResultDocument = HydratedDocument<MatchResult>;

@Schema({ timestamps: true, collection: 'matchResults' })
export class MatchResult {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match', required: true, index: true }) match: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) submittedBy: Types.ObjectId;
  /** Which side the submitter belongs to (0/1); -1 for an organizer/admin entry. */
  @Prop({ required: true }) submitterSide: number;
  @Prop({ required: true, min: 0, max: 99 }) scoreA: number;
  @Prop({ required: true, min: 0, max: 99 }) scoreB: number;
  /** Knockout draws need a penalty winner. */
  @Prop({ type: Number, default: null }) penaltyWinnerSide: number | null;
  @Prop({ maxlength: 500 }) notes?: string;

  @Prop({ type: String, enum: RESULT_STATUSES, default: ResultStatus.PENDING_CONFIRMATION, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) respondedBy?: Types.ObjectId;
  @Prop() respondedAt?: Date;
  @Prop({ maxlength: 1000 }) disputeReason?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) resolvedBy?: Types.ObjectId;
  @Prop({ maxlength: 1000 }) resolutionNote?: string;
  @Prop() resolvedAt?: Date;

  createdAt: Date;
  updatedAt: Date;
}
export const MatchResultSchema = SchemaFactory.createForClass(MatchResult);
// Only one result per match may be pending or disputed at a time (duplicate prevention).
MatchResultSchema.index(
  { match: 1 },
  { unique: true, partialFilterExpression: { status: { $in: [ResultStatus.PENDING_CONFIRMATION, ResultStatus.DISPUTED] } }, name: 'one_open_result_per_match' },
);

export type MatchEvidenceDocument = HydratedDocument<MatchEvidence>;

@Schema({ timestamps: true, collection: 'matchEvidence' })
export class MatchEvidence {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match', required: true, index: true }) match: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'MatchResult' }) result?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) uploadedBy: Types.ObjectId;
  @Prop({ required: true }) url: string;
  @Prop() storageKey?: string;
  @Prop() caption?: string;
  createdAt: Date;
}
export const MatchEvidenceSchema = SchemaFactory.createForClass(MatchEvidence);
