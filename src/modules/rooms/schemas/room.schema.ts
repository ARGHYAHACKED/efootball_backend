import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { MatchType, RoomStatus, RoomVisibility } from '@kickoff/shared';
import { MATCH_TYPES, PLATFORMS, ROOM_STATUSES, ROOM_VISIBILITIES } from '../../../common/utils/enums.js';

export type RoomDocument = HydratedDocument<Room>;

@Schema({ timestamps: true, collection: 'rooms' })
export class Room {
  @Prop({ required: true, trim: true, maxlength: 80 }) title: string;
  @Prop({ type: String, enum: MATCH_TYPES, default: MatchType.FRIENDLY }) matchType: string;
  @Prop({ type: String, enum: PLATFORMS, required: true }) platform: string;

  /** eFootball in-game room ID and password. Only revealed to participants/invitees. */
  @Prop({ trim: true }) gameRoomId?: string;
  @Prop({ trim: true }) gameRoomPassword?: string;

  @Prop({ maxlength: 500, default: '' }) description: string;
  @Prop({ type: String, enum: ROOM_VISIBILITIES, default: RoomVisibility.PUBLIC, index: true }) visibility: string;
  @Prop({ maxlength: 200 }) requirements?: string;
  @Prop() minElo?: number;

  @Prop({ type: String, enum: ROOM_STATUSES, default: RoomStatus.OPEN, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) owner: Types.ObjectId;
  @Prop({ default: 2 }) capacity: number;
  @Prop({ default: 1 }) participantCount: number;

  /** Secret code that lets someone holding the link join a private room. */
  @Prop({ select: false }) inviteCode?: string;
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'User', default: [] }) invited: Types.ObjectId[];

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match' }) match?: Types.ObjectId;
  @Prop() closedAt?: Date;
  /** When the room closes by itself if nobody has joined. */
  @Prop({ index: true }) expiresAt?: Date;

  /** Set when the room is run by a platform host account (shown to players as an official room). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'HostAccount', index: true }) hostAccount?: Types.ObjectId;

  createdAt: Date;
  updatedAt: Date;
}
export const RoomSchema = SchemaFactory.createForClass(Room);
RoomSchema.index({ visibility: 1, status: 1, createdAt: -1 });
RoomSchema.index({ inviteCode: 1 }, { sparse: true });

export type RoomParticipantDocument = HydratedDocument<RoomParticipant>;

@Schema({ timestamps: true, collection: 'roomParticipants' })
export class RoomParticipant {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room', required: true }) room: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) user: Types.ObjectId;
  @Prop({ default: false }) isOwner: boolean;
  /** For 2v2 rooms: 0 or 1. */
  @Prop({ default: 0 }) team: number;
  createdAt: Date;
}
export const RoomParticipantSchema = SchemaFactory.createForClass(RoomParticipant);
RoomParticipantSchema.index({ room: 1, user: 1 }, { unique: true });
