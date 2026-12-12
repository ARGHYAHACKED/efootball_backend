import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';

export type SessionDocument = HydratedDocument<Session>;

/**
 * One row per refresh token. Rotation: each refresh revokes the presented
 * token and issues a new one in the same `family`. Presenting an already
 * revoked token (reuse) revokes the whole family.
 */
@Schema({ timestamps: true, collection: 'sessions' })
export class Session {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true })
  user: Types.ObjectId;

  @Prop({ required: true })
  family: string;

  @Prop({ required: true })
  tokenHash: string;

  @Prop({ required: true })
  expiresAt: Date;

  @Prop()
  revokedAt?: Date;

  @Prop()
  replacedBy?: string;

  @Prop()
  userAgent?: string;

  @Prop()
  ip?: string;

  @Prop()
  lastUsedAt?: Date;

  createdAt: Date;
}

export const SessionSchema = SchemaFactory.createForClass(Session);
SessionSchema.index({ tokenHash: 1 }, { unique: true });
SessionSchema.index({ family: 1 });
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
