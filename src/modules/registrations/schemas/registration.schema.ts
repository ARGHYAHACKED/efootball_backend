import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { RegistrationStatus } from '@kickoff/shared';
import { REGISTRATION_STATUSES } from '../../../common/utils/enums.js';

export type TournamentRegistrationDocument = HydratedDocument<TournamentRegistration>;

/** A tournament entrant: a solo player, or a duo team (captain + partner) in 2v2. */
@Schema({ timestamps: true, collection: 'tournamentRegistrations' })
export class TournamentRegistration {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', required: true }) tournament: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) partner?: Types.ObjectId;
  @Prop() teamName?: string;
  /** Display label: username or team name. */
  @Prop({ required: true }) displayName: string;
  @Prop() seed?: number;
  @Prop() group?: string;

  @Prop({ type: String, enum: REGISTRATION_STATUSES, default: RegistrationStatus.PENDING_PAYMENT, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Transaction' }) transaction?: Types.ObjectId;
  @Prop() confirmedAt?: Date;
  @Prop() cancelledAt?: Date;
  @Prop() finalPlacement?: number;
  @Prop({ default: false }) eliminated: boolean;

  createdAt: Date;
  updatedAt: Date;
}
export const TournamentRegistrationSchema = SchemaFactory.createForClass(TournamentRegistration);
// A user may hold only one active registration per tournament.
TournamentRegistrationSchema.index(
  { tournament: 1, user: 1 },
  { unique: true, partialFilterExpression: { status: { $in: [RegistrationStatus.PENDING_PAYMENT, RegistrationStatus.CONFIRMED] } }, name: 'one_active_registration' },
);
TournamentRegistrationSchema.index({ tournament: 1, partner: 1 }, { sparse: true });
TournamentRegistrationSchema.index({ user: 1, createdAt: -1 });
