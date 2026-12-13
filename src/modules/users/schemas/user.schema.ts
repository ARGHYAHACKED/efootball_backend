import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { ACCOUNT_STATUSES, ADMIN_PERMISSIONS, ROLES_LIST } from '../../../common/utils/enums.js';
import { AccountStatus, Role } from '@kickoff/shared';

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true, collection: 'users' })
export class User {
  @Prop({ required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ required: true, trim: true })
  username: string;

  /** Lowercased copy for case-insensitive uniqueness. */
  @Prop({ required: true })
  usernameLower: string;

  @Prop({ select: false })
  passwordHash?: string;

  @Prop({ index: true, sparse: true })
  googleId?: string;

  @Prop({ type: String, enum: ROLES_LIST, default: Role.PLAYER, index: true })
  role: Role;

  @Prop({ type: [String], enum: ADMIN_PERMISSIONS, default: [] })
  permissions: string[];

  @Prop({ type: String, enum: ACCOUNT_STATUSES, default: AccountStatus.ACTIVE, index: true })
  status: AccountStatus;

  @Prop()
  statusReason?: string;

  @Prop()
  suspendedUntil?: Date;

  @Prop({ default: false })
  emailVerified: boolean;

  @Prop({ select: false })
  emailVerifyTokenHash?: string;

  @Prop({ select: false })
  emailVerifyExpires?: Date;

  @Prop({ select: false })
  passwordResetTokenHash?: string;

  @Prop({ select: false })
  passwordResetExpires?: Date;

  @Prop()
  lastLoginAt?: Date;

  /**
   * Platform-run host account (HOST-001 … HOST-048), managed from Super Admin → Bot Users.
   * It has no password and no player profile: it cannot sign in, and it is left out of
   * player counts, search, leaderboards, ELO and tournaments.
   */
  @Prop({ default: false, index: true })
  isHost: boolean;

  @Prop({ default: 0, select: false })
  failedLoginCount: number;

  @Prop({ select: false })
  lockedUntil?: Date;

  createdAt: Date;
  updatedAt: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ email: 1 }, { unique: true });
UserSchema.index({ usernameLower: 1 }, { unique: true });
UserSchema.index({ createdAt: -1 });
