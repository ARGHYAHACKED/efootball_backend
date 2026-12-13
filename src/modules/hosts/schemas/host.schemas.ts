import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { GamingPlatform, HOST_GROUPS, HOST_SHIFT_HOURS } from '@kickoff/shared';
import { PLATFORMS } from '../../../common/utils/enums.js';

/** Settings used whenever the platform opens a room for a host account. */
@Schema({ _id: false })
export class HostRoomTemplate {
  @Prop({ trim: true, maxlength: 80 }) title?: string;
  @Prop({ type: String, enum: PLATFORMS, default: GamingPlatform.CROSSPLAY }) platform: string;
  @Prop({ maxlength: 500, default: '' }) description: string;
  @Prop({ maxlength: 200 }) requirements?: string;
}
const HostRoomTemplateSchema = SchemaFactory.createForClass(HostRoomTemplate);

export type HostAccountDocument = HydratedDocument<HostAccount>;

/**
 * A platform-run host account (HOST-001 … HOST-048). The linked User record
 * (`isHost: true`) owns the rooms; it has no password and no player profile, so it
 * cannot sign in and never appears in player lists, ELO or tournaments.
 * Super admins operate it from the console.
 */
@Schema({ timestamps: true, collection: 'hostAccounts' })
export class HostAccount {
  /** Stable account ID, e.g. HOST-001. */
  @Prop({ required: true }) code: string;
  @Prop({ required: true }) number: number;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
  @Prop({ type: String, enum: HOST_GROUPS, required: true, index: true }) group: string;
  @Prop({ default: true, index: true }) active: boolean;

  @Prop({ required: true, maxlength: 60 }) displayName: string;
  @Prop() avatarUrl?: string;
  @Prop({ maxlength: 500, default: '' }) bio: string;
  /** Internal notes for super admins; never shown to players. */
  @Prop({ maxlength: 1000, default: '' }) notes: string;

  /** Open a room automatically while this account's group is on shift. */
  @Prop({ default: true }) autoOpenRoom: boolean;
  @Prop({ type: HostRoomTemplateSchema, default: () => ({}) }) roomTemplate: HostRoomTemplate;

  /** Most recent room this account opened (may already be closed). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room' }) currentRoom?: Types.ObjectId;
  /** Short lock so two scheduler runs (or two servers) never open two rooms at once. */
  @Prop() roomLockUntil?: Date;

  @Prop({ default: 0 }) roomsOpened: number;
  @Prop({ default: 0 }) playersJoined: number;
  @Prop({ default: 0 }) matchesPlayed: number;
  @Prop() lastActivityAt?: Date;

  createdAt: Date;
  updatedAt: Date;
}
export const HostAccountSchema = SchemaFactory.createForClass(HostAccount);
HostAccountSchema.index({ code: 1 }, { unique: true });
HostAccountSchema.index({ number: 1 }, { unique: true });
HostAccountSchema.index({ user: 1 }, { unique: true });

export type HostShiftStateDocument = HydratedDocument<HostShiftState>;

/**
 * The single shift-rotation record. The active group is computed from `anchorAt`
 * (when group A last started a cycle), so it is the same after any restart:
 * group = floor((now - anchorAt) / shiftHours) mod 3.
 */
@Schema({ timestamps: true, collection: 'hostShiftState' })
export class HostShiftState {
  @Prop({ required: true, default: 'global' }) key: string;
  @Prop({ required: true }) anchorAt: Date;
  @Prop({ default: HOST_SHIFT_HOURS }) shiftHours: number;
  @Prop({ default: false }) paused: boolean;
  /** Group kept on duty while paused. */
  @Prop({ type: String, enum: HOST_GROUPS }) pausedGroup?: string;
  @Prop() pausedAt?: Date;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) pausedBy?: Types.ObjectId;

  /** Last group the scheduler saw on duty, and when that shift began. */
  @Prop({ type: String, enum: HOST_GROUPS }) currentGroup?: string;
  @Prop() currentShiftStartedAt?: Date;
  @Prop() lastTickAt?: Date;
  @Prop() lastRotationAt?: Date;
}
export const HostShiftStateSchema = SchemaFactory.createForClass(HostShiftState);
HostShiftStateSchema.index({ key: 1 }, { unique: true });

export type HostJoinEventDocument = HydratedDocument<HostJoinEvent>;

/** A registered player joined a host account's room. One record per (room, player). */
@Schema({ timestamps: true, collection: 'hostJoinEvents' })
export class HostJoinEvent {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'HostAccount', required: true }) host: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room', required: true }) room: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) player: Types.ObjectId;
  @Prop({ required: true }) playerUsername: string;
  @Prop({ required: true }) joinedAt: Date;
  /** Set when the player joined the same room again after leaving. */
  @Prop() rejoinedAt?: Date;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match' }) match?: Types.ObjectId;
  /** Super-admin notifications created for this join (one per super admin). */
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'Notification', default: [] }) notifications: Types.ObjectId[];
  createdAt: Date;
}
export const HostJoinEventSchema = SchemaFactory.createForClass(HostJoinEvent);
HostJoinEventSchema.index({ room: 1, player: 1 }, { unique: true });
HostJoinEventSchema.index({ host: 1, joinedAt: -1 });
HostJoinEventSchema.index({ player: 1 });

export type HostActivityDocument = HydratedDocument<HostActivity>;

/** Activity history of one host account: room lifecycle, joins, matches, results and admin actions. */
@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: 'hostActivities' })
export class HostActivity {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'HostAccount', required: true }) host: Types.ObjectId;
  /** e.g. room.opened, room.closed, player.joined, match.started, result.submitted, result.confirmed, admin.* */
  @Prop({ required: true }) type: string;
  @Prop({ required: true, maxlength: 300 }) message: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) actor?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room' }) room?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match' }) match?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) player?: Types.ObjectId;
  @Prop({ type: Object }) metadata?: Record<string, unknown>;
  createdAt: Date;
}
export const HostActivitySchema = SchemaFactory.createForClass(HostActivity);
HostActivitySchema.index({ host: 1, createdAt: -1 });
