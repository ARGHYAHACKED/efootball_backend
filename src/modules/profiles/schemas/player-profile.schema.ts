import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { DEFAULT_ELO } from '@kickoff/shared';
import { PLATFORMS } from '../../../common/utils/enums.js';

export type PlayerProfileDocument = HydratedDocument<PlayerProfile>;

@Schema({ _id: false })
export class RecordStats {
  @Prop({ default: 0 }) played: number;
  @Prop({ default: 0 }) wins: number;
  @Prop({ default: 0 }) losses: number;
  @Prop({ default: 0 }) draws: number;
  @Prop({ default: 0 }) goalsFor: number;
  @Prop({ default: 0 }) goalsAgainst: number;
}
const RecordStatsSchema = SchemaFactory.createForClass(RecordStats);

@Schema({ _id: false })
export class Achievement {
  @Prop({ required: true }) title: string;
  @Prop() description?: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament' }) tournament?: Types.ObjectId;
  @Prop() placement?: number;
  @Prop({ default: false }) verified: boolean;
  @Prop({ default: () => new Date() }) awardedAt: Date;
}
const AchievementSchema = SchemaFactory.createForClass(Achievement);

@Schema({ timestamps: true, collection: 'playerProfiles' })
export class PlayerProfile {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  user: Types.ObjectId;

  /** Denormalised for fast leaderboard/profile lookups. */
  @Prop({ required: true })
  username: string;

  @Prop({ default: '' }) fullName: string;
  @Prop() avatarUrl?: string;
  @Prop() coverUrl?: string;
  @Prop({ default: 'India' }) country: string;
  @Prop({ index: true }) state?: string;
  @Prop() city?: string;
  @Prop() phone?: string;
  @Prop({ type: String, enum: PLATFORMS }) platform?: string;
  @Prop() efootballId?: string;
  @Prop({ maxlength: 500, default: '' }) bio: string;
  @Prop() experienceYears?: number;

  /** Casual (friendly) record: never affects ranking. */
  @Prop({ type: RecordStatsSchema, default: () => ({}) })
  casual: RecordStats;

  /** Competitive record (ranked rooms + tournaments): drives ELO and leaderboards. */
  @Prop({ type: RecordStatsSchema, default: () => ({}) })
  competitive: RecordStats;

  @Prop({ default: DEFAULT_ELO, index: true }) elo: number;
  @Prop({ default: DEFAULT_ELO }) peakElo: number;
  @Prop({ default: 0 }) currentStreak: number;
  @Prop({ default: 0 }) bestStreak: number;
  @Prop({ default: 0 }) tournamentsPlayed: number;
  @Prop({ default: 0 }) tournamentsWon: number;
  @Prop({ default: 0 }) followersCount: number;
  @Prop({ default: 0 }) followingCount: number;

  @Prop({ type: [AchievementSchema], default: [] })
  achievements: Achievement[];

  @Prop({ default: false }) profileCompleted: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const PlayerProfileSchema = SchemaFactory.createForClass(PlayerProfile);
PlayerProfileSchema.index({ user: 1 }, { unique: true });
PlayerProfileSchema.index({ username: 1 });
PlayerProfileSchema.index({ elo: -1, 'competitive.wins': -1 });
PlayerProfileSchema.index({ state: 1, elo: -1 });
