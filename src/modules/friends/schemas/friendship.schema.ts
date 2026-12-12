import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { FriendshipStatus } from '@kickoff/shared';
import { FRIENDSHIP_STATUSES } from '../../../common/utils/enums.js';

export type FriendshipDocument = HydratedDocument<Friendship>;

/**
 * Friend requests and friendships. `pairKey` = sorted "idA:idB" so only one
 * relationship can exist per pair regardless of who sent it.
 */
@Schema({ timestamps: true, collection: 'friendships' })
export class Friendship {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) requester: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) recipient: Types.ObjectId;
  @Prop({ required: true }) pairKey: string;
  @Prop({ type: String, enum: FRIENDSHIP_STATUSES, default: FriendshipStatus.PENDING }) status: string;
  @Prop() acceptedAt?: Date;
}
export const FriendshipSchema = SchemaFactory.createForClass(Friendship);
FriendshipSchema.index({ pairKey: 1 }, { unique: true });
FriendshipSchema.index({ recipient: 1, status: 1 });

export type FollowDocument = HydratedDocument<Follow>;

@Schema({ timestamps: true, collection: 'follows' })
export class Follow {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) follower: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) following: Types.ObjectId;
}
export const FollowSchema = SchemaFactory.createForClass(Follow);
FollowSchema.index({ follower: 1, following: 1 }, { unique: true });
