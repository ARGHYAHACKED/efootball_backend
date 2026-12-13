import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';

export type RoomMessageDocument = HydratedDocument<RoomMessage>;

/** Chat message between the people in a room (owner and joined players). */
@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: 'roomMessages' })
export class RoomMessage {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room', required: true }) room: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) author: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 1000 }) body: string;
  createdAt: Date;
}
export const RoomMessageSchema = SchemaFactory.createForClass(RoomMessage);
RoomMessageSchema.index({ room: 1, createdAt: 1 });
