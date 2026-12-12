import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { PrizeStatus, RefundStatus, TransactionStatus } from '@kickoff/shared';
import { PRIZE_STATUSES, REFUND_STATUSES, TRANSACTION_STATUSES } from '../../../common/utils/enums.js';

export type TransactionDocument = HydratedDocument<Transaction>;

/** Every money movement through Razorpay. Amounts are integer paise. No card data is ever stored. */
@Schema({ timestamps: true, collection: 'transactions' })
export class Transaction {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) user: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', index: true }) tournament?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration' }) registration?: Types.ObjectId;
  @Prop({ default: 'tournament_entry' }) purpose: string;
  @Prop({ required: true, min: 0 }) amount: number;
  @Prop({ default: 'INR' }) currency: string;
  /** Platform commission (paise) captured at payment time, from settings. */
  @Prop({ default: 0 }) commissionAmount: number;
  @Prop({ default: 0 }) commissionPercent: number;

  @Prop({ type: String, enum: TRANSACTION_STATUSES, default: TransactionStatus.CREATED, index: true }) status: string;
  @Prop({ required: true }) razorpayOrderId: string;
  @Prop() razorpayPaymentId?: string;
  @Prop({ select: false }) razorpaySignature?: string;
  @Prop() receipt: string;
  @Prop() method?: string;
  @Prop() failureReason?: string;
  @Prop() paidAt?: Date;
  @Prop({ default: 0 }) refundedAmount: number;
  /** Razorpay webhook event ids already processed (idempotency). */
  @Prop({ type: [String], default: [], select: false }) processedEvents: string[];

  createdAt: Date;
  updatedAt: Date;
}
export const TransactionSchema = SchemaFactory.createForClass(Transaction);
TransactionSchema.index({ razorpayOrderId: 1 }, { unique: true });
TransactionSchema.index({ razorpayPaymentId: 1 }, { unique: true, sparse: true });
TransactionSchema.index({ status: 1, createdAt: -1 });

export type RefundDocument = HydratedDocument<Refund>;

@Schema({ timestamps: true, collection: 'refunds' })
export class Refund {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Transaction', required: true, index: true }) transaction: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) user: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament' }) tournament?: Types.ObjectId;
  @Prop({ required: true, min: 1 }) amount: number;
  @Prop({ required: true, maxlength: 1000 }) reason: string;
  @Prop({ type: String, enum: REFUND_STATUSES, default: RefundStatus.REQUESTED, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) requestedBy: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) reviewedBy?: Types.ObjectId;
  @Prop() reviewNote?: string;
  @Prop() razorpayRefundId?: string;
  @Prop() processedAt?: Date;
  createdAt: Date;
}
export const RefundSchema = SchemaFactory.createForClass(Refund);
// One open refund per transaction.
RefundSchema.index(
  { transaction: 1 },
  { unique: true, partialFilterExpression: { status: { $in: [RefundStatus.REQUESTED, RefundStatus.APPROVED] } }, name: 'one_open_refund' },
);

export type PrizeDistributionDocument = HydratedDocument<PrizeDistribution>;

/** Prize payout records. Payouts happen off-platform; this tracks approval and the external reference. */
@Schema({ timestamps: true, collection: 'prizeDistributions' })
export class PrizeDistribution {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament', required: true, index: true }) tournament: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TournamentRegistration', required: true }) registration: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) recipient: Types.ObjectId;
  @Prop({ required: true }) placement: number;
  @Prop({ required: true, min: 1 }) amount: number;
  @Prop({ type: String, enum: PRIZE_STATUSES, default: PrizeStatus.REQUESTED, index: true }) status: string;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) requestedBy: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' }) approvedBy?: Types.ObjectId;
  @Prop() approvedAt?: Date;
  @Prop() payoutReference?: string;
  @Prop() payoutMethod?: string;
  @Prop() paidAt?: Date;
  @Prop() note?: string;
  createdAt: Date;
}
export const PrizeDistributionSchema = SchemaFactory.createForClass(PrizeDistribution);
PrizeDistributionSchema.index(
  { tournament: 1, placement: 1 },
  { unique: true, partialFilterExpression: { status: { $in: [PrizeStatus.REQUESTED, PrizeStatus.APPROVED, PrizeStatus.PAID] } }, name: 'one_active_prize_per_placement' },
);
