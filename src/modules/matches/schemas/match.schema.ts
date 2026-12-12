import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { MatchStatus } from '@kickoff/shared';
import { MATCH_CATEGORIES, MATCH_STATUSES, MATCH_TYPES, PLATFORMS } from '../../../common/utils/enums.js';

export type MatchDocument = HydratedDocument<Match>;

@Schema({ _id: false })
export class MatchSide {
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'User', required: true }) users: Types.ObjectId[];
  /** Tournament registration (solo player or duo team) this side represents. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration' }) registration?: Types.ObjectId;
  @Prop() score?: number;
}
const MatchSideSchema = SchemaFactory.createForClass(MatchSide);

@Schema({ _id: false })
export class EloChange {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) user: Types.ObjectId;
  @Prop() before: number;
  @Prop() after: number;
}
const EloChangeSchema = SchemaFactory.createForClass(EloChange);

/** A single real game played in KONAMI eFootball, recorded manually. */
@Schema({ timestamps: true, collection: 'matches' })
export class Match {
  @Prop({ type: String, enum: MATCH_CATEGORIES, required: true, index: true }) category: string;
  @Prop({ type: String, enum: MATCH_TYPES, required: true }) matchType: string;
  @Prop({ type: String, enum: PLATFORMS }) platform?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room', index: true }) room?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', index: true }) tournament?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentMatch' }) tournamentMatch?: Types.ObjectId;

  @Prop({ type: [MatchSideSchema], required: true }) sides: MatchSide[];
  /** Flattened list of all user ids, for "my matches" queries. */
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'User', index: true }) participants: Types.ObjectId[];

  @Prop({ type: String, enum: MATCH_STATUSES, default: MatchStatus.AWAITING_RESULT, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'MatchResult' }) currentResult?: Types.ObjectId;

  /** 0 = side A won, 1 = side B won, null = draw. */
  @Prop({ type: Number, default: null }) winnerSide: number | null;
  @Prop() scheduledAt?: Date;
  @Prop() confirmedAt?: Date;

  @Prop({ default: false }) statsApplied: boolean;
  @Prop({ type: [EloChangeSchema], default: [] }) eloChanges: EloChange[];

  createdAt: Date;
  updatedAt: Date;
}
export const MatchSchema = SchemaFactory.createForClass(Match);
MatchSchema.index({ participants: 1, createdAt: -1 });
MatchSchema.index({ status: 1, confirmedAt: -1 });
MatchSchema.index({ category: 1, status: 1, confirmedAt: -1 });
MatchSchema.index({ tournamentMatch: 1 }, { unique: true, sparse: true });
