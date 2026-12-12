import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { MatchStatus, TournamentStatus } from '@kickoff/shared';
import { MATCH_STATUSES, PLATFORMS, TOURNAMENT_FORMATS, TOURNAMENT_STATUSES } from '../../../common/utils/enums.js';

export type TournamentDocument = HydratedDocument<Tournament>;

@Schema({ _id: false })
export class PrizeSplit {
  @Prop({ required: true }) placement: number;
  /** Amount in paise. */
  @Prop({ required: true, min: 0 }) amount: number;
}
const PrizeSplitSchema = SchemaFactory.createForClass(PrizeSplit);

@Schema({ timestamps: true, collection: 'tournaments' })
export class Tournament {
  @Prop({ required: true, trim: true, maxlength: 120 }) name: string;
  @Prop({ required: true, unique: true }) slug: string;
  @Prop() bannerUrl?: string;
  @Prop({ maxlength: 5000, default: '' }) description: string;
  @Prop({ default: 'eFootball 2026' }) gameVersion: string;
  @Prop({ type: String, enum: PLATFORMS, required: true }) platform: string;
  @Prop({ type: String, enum: TOURNAMENT_FORMATS, required: true }) format: string;
  @Prop({ required: true, min: 2, max: 512 }) maxParticipants: number;
  /** Group stage: players per group, and how many advance from each. */
  @Prop({ default: 4 }) groupSize: number;
  @Prop({ default: 2 }) advancePerGroup: number;

  @Prop({ required: true }) registrationStart: Date;
  @Prop({ required: true }) registrationDeadline: Date;
  @Prop({ required: true, index: true }) startDate: Date;

  /** Entry fee in paise (0 = free). */
  @Prop({ default: 0, min: 0 }) entryFee: number;
  /** Prize pool in paise. */
  @Prop({ default: 0, min: 0 }) prizePool: number;
  @Prop({ type: [PrizeSplitSchema], default: [] }) prizeSplits: PrizeSplit[];

  @Prop({ maxlength: 10000, default: '' }) rules: string;
  @Prop({ maxlength: 2000, default: '' }) eligibility: string;
  @Prop() minElo?: number;
  @Prop() stateRestriction?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) organizer: Types.ObjectId;
  /** Additional users authorised to manage this tournament. */
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'User', default: [] }) managers: Types.ObjectId[];

  @Prop({ type: String, enum: TOURNAMENT_STATUSES, default: TournamentStatus.DRAFT, index: true }) status: string;
  @Prop() rejectionReason?: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) approvedBy?: Types.ObjectId;
  @Prop() approvedAt?: Date;

  @Prop({ default: 0 }) registeredCount: number;
  @Prop({ default: false }) bracketGenerated: boolean;
  @Prop({ default: 0 }) currentRound: number;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration' }) winner?: Types.ObjectId;
  @Prop({ type: [Object], default: [] }) finalStandings: { registration: Types.ObjectId; placement: number; label: string }[];
  @Prop() completedAt?: Date;
  @Prop() cancelledReason?: string;
  @Prop({ default: false }) featured: boolean;

  createdAt: Date;
  updatedAt: Date;
}
export const TournamentSchema = SchemaFactory.createForClass(Tournament);
TournamentSchema.index({ status: 1, startDate: 1 });
TournamentSchema.index({ name: 'text', description: 'text' });

export type TournamentRoundDocument = HydratedDocument<TournamentRound>;

@Schema({ timestamps: true, collection: 'tournamentRounds' })
export class TournamentRound {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', required: true }) tournament: Types.ObjectId;
  /** 'group' | 'league' | 'knockout' */
  @Prop({ required: true }) stage: string;
  @Prop({ required: true }) number: number;
  @Prop({ required: true }) name: string;
  @Prop() group?: string;
  @Prop() scheduledAt?: Date;
  @Prop({ default: 'pending' }) status: string; // pending | active | completed
}
export const TournamentRoundSchema = SchemaFactory.createForClass(TournamentRound);
TournamentRoundSchema.index({ tournament: 1, stage: 1, number: 1, group: 1 }, { unique: true });

export type TournamentMatchDocument = HydratedDocument<TournamentMatch>;

/** A bracket/fixture slot. Linked to a `matches` document once both sides are known. */
@Schema({ timestamps: true, collection: 'tournamentMatches' })
export class TournamentMatch {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', required: true, index: true }) tournament: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRound', required: true }) round: Types.ObjectId;
  @Prop({ required: true }) stage: string;
  @Prop({ required: true }) roundNumber: number;
  @Prop({ required: true }) position: number;
  @Prop() group?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration', default: null }) sideA: Types.ObjectId | null;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration', default: null }) sideB: Types.ObjectId | null;
  @Prop({ default: false }) isBye: boolean;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentMatch', default: null }) nextMatch: Types.ObjectId | null;
  /** Which slot of nextMatch the winner fills: 0 = sideA, 1 = sideB. */
  @Prop({ type: Number, default: null }) nextSlot: number | null;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match' }) match?: Types.ObjectId;
  @Prop({ type: String, enum: MATCH_STATUSES, default: MatchStatus.SCHEDULED }) status: string;
  @Prop() scheduledAt?: Date;
  @Prop() scoreA?: number;
  @Prop() scoreB?: number;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration', default: null }) winner: Types.ObjectId | null;
}
export const TournamentMatchSchema = SchemaFactory.createForClass(TournamentMatch);
TournamentMatchSchema.index({ tournament: 1, stage: 1, roundNumber: 1, position: 1, group: 1 });
