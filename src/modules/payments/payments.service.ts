import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  NotificationType, PrizeStatus, RefundStatus, RegistrationStatus, ROLE_RANK, Role, TournamentStatus, TransactionStatus,
} from '@kickoff/shared';
import { PrizeDistribution, Refund, Transaction, type PrizeDistributionDocument, type RefundDocument, type TransactionDocument } from './schemas/payment.schemas.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { TournamentRegistration, type TournamentRegistrationDocument } from '../registrations/schemas/registration.schema.js';
import { RazorpayGateway } from './razorpay.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import { paginate } from '../../common/utils/pagination.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectModel(Transaction.name) private readonly transactions: Model<TransactionDocument>,
    @InjectModel(Refund.name) private readonly refunds: Model<RefundDocument>,
    @InjectModel(PrizeDistribution.name) private readonly prizes: Model<PrizeDistributionDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(TournamentRegistration.name) private readonly regs: Model<TournamentRegistrationDocument>,
    private readonly gateway: RazorpayGateway,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly events: DomainEvents,
  ) {}

  async assertPaymentsAvailable() {
    const s = await this.settings.get();
    if (!s.paymentsEnabled) throw new ConflictException('Payments are temporarily disabled');
    if (!this.gateway.enabled) throw new ConflictException('Online payments are not configured yet. Please try again later.');
  }

  /** Create a Razorpay order + pending transaction for a registration. */
  async createEntryOrder(user: JwtUser, tournament: TournamentDocument, registrationId: Types.ObjectId) {
    await this.assertPaymentsAvailable();
    const s = await this.settings.get();
    const receipt = `ka_${String(registrationId).slice(-12)}_${Date.now().toString(36)}`.slice(0, 40);
    const order = await this.gateway.createOrder(tournament.entryFee, receipt, {
      tournamentId: String(tournament._id), registrationId: String(registrationId), userId: user.sub,
    });
    const commission = Math.round((tournament.entryFee * s.commissionPercent) / 100);
    const tx = await this.transactions.create({
      user: user.sub, tournament: tournament._id, registration: registrationId, amount: order.amount, currency: order.currency,
      commissionPercent: s.commissionPercent, commissionAmount: commission, razorpayOrderId: order.id, receipt,
    });
    await this.regs.updateOne({ _id: registrationId }, { $set: { transaction: tx._id } });
    await this.audit.log({ actor: user, action: 'payment.order_created', targetType: 'transaction', targetId: tx._id, metadata: { amount: order.amount, orderId: order.id } });
    return {
      transactionId: String(tx._id), orderId: order.id, amount: order.amount, currency: order.currency, keyId: this.gateway.keyId,
      name: tournament.name, description: `Entry fee · ${tournament.name}`,
    };
  }

  /** Client-side checkout callback. Signature verified server-side; never trust the client's "success". */
  async verifyCheckout(user: JwtUser, dto: { orderId: string; paymentId: string; signature: string }) {
    const tx = await this.transactions.findOne({ razorpayOrderId: dto.orderId });
    if (!tx) throw new NotFoundException('Order not found');
    if (String(tx.user) !== user.sub) throw new ForbiddenException();
    if (!this.gateway.verifyPaymentSignature(dto.orderId, dto.paymentId, dto.signature)) {
      await this.audit.log({ actor: user, action: 'payment.signature_invalid', targetType: 'transaction', targetId: tx._id, severity: 'critical' });
      throw new BadRequestException('Payment verification failed');
    }
    await this.markPaid(tx._id, dto.paymentId, 'checkout', dto.signature);
    return this.receipt(String(tx._id), user);
  }

  /** Idempotent: only the first CREATED/FAILED -> PAID transition triggers registration confirmation. */
  async markPaid(txId: Types.ObjectId, paymentId: string, source: string, signature?: string, method?: string) {
    const updated = await this.transactions.findOneAndUpdate(
      { _id: txId, status: { $in: [TransactionStatus.CREATED, TransactionStatus.FAILED] } },
      { $set: { status: TransactionStatus.PAID, razorpayPaymentId: paymentId, razorpaySignature: signature, paidAt: new Date(), method } },
      { returnDocument: 'after' },
    );
    if (!updated) return false;
    await this.audit.log({ action: 'payment.captured', targetType: 'transaction', targetId: txId, metadata: { paymentId, source, amount: updated.amount } });
    await this.events.emit('payment.captured', { transactionId: String(txId) });
    return true;
  }

  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined, eventId: string | undefined, body: any) {
    if (!this.gateway.verifyWebhookSignature(rawBody, signature)) {
      await this.audit.log({ action: 'payment.webhook_signature_invalid', severity: 'critical', metadata: { eventId } });
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const event: string = body?.event;
    const payment = body?.payload?.payment?.entity;
    const refund = body?.payload?.refund?.entity;
    const orderId: string | undefined = payment?.order_id;
    const id = eventId ?? `${event}:${payment?.id ?? refund?.id}`;

    if (event === 'payment.captured' || event === 'order.paid') {
      const tx = orderId ? await this.transactions.findOne({ razorpayOrderId: orderId }) : null;
      if (!tx) return { ok: true, ignored: 'unknown order' };
      if (!(await this.claimEvent(tx._id, id))) return { ok: true, duplicate: true };
      if (payment.amount !== tx.amount) {
        await this.audit.log({ action: 'payment.amount_mismatch', targetType: 'transaction', targetId: tx._id, severity: 'critical', metadata: { expected: tx.amount, got: payment.amount } });
        return { ok: true, flagged: 'amount mismatch' };
      }
      await this.markPaid(tx._id, payment.id, 'webhook', undefined, payment.method);
    } else if (event === 'payment.failed') {
      const tx = orderId ? await this.transactions.findOne({ razorpayOrderId: orderId }) : null;
      if (!tx) return { ok: true, ignored: 'unknown order' };
      if (!(await this.claimEvent(tx._id, id))) return { ok: true, duplicate: true };
      await this.transactions.updateOne(
        { _id: tx._id, status: TransactionStatus.CREATED },
        { $set: { status: TransactionStatus.FAILED, failureReason: payment?.error_description ?? 'Payment failed' } },
      );
    } else if (event === 'refund.processed') {
      const r = refund?.id ? await this.refunds.findOne({ razorpayRefundId: refund.id }) : null;
      if (r && r.status !== RefundStatus.PROCESSED) {
        await this.completeRefund(r, refund.id);
      }
    }
    return { ok: true };
  }

  private async claimEvent(txId: Types.ObjectId, eventId: string) {
    const res = await this.transactions.updateOne({ _id: txId, processedEvents: { $ne: eventId } }, { $push: { processedEvents: eventId } });
    return res.modifiedCount === 1;
  }

  async history(userId: string, page: number, limit: number) {
    return paginate(this.transactions, { user: new Types.ObjectId(userId) }, { page, limit }, {
      populate: { path: 'tournament', select: 'name slug' },
    });
  }

  async receipt(id: string, user: JwtUser) {
    const tx = await this.transactions.findById(id).populate('tournament', 'name slug startDate organizer').populate('user', 'username email').lean();
    if (!tx) throw new NotFoundException('Transaction not found');
    const isStaff = ROLE_RANK[user.role] >= ROLE_RANK[Role.ADMIN];
    if (String((tx.user as any)._id) !== user.sub && !isStaff) throw new ForbiddenException();
    const refunds = await this.refunds.find({ transaction: tx._id }).sort({ createdAt: -1 }).lean();
    const registration = tx.registration ? await this.regs.findById(tx.registration).select('status displayName').lean() : null;
    return { ...tx, refunds, registration };
  }

  // ---------- refunds ----------

  async requestRefund(user: JwtUser, transactionId: string, reason: string) {
    const tx = await this.transactions.findById(transactionId);
    if (!tx) throw new NotFoundException('Transaction not found');
    if (String(tx.user) !== user.sub) throw new ForbiddenException();
    if (tx.status !== TransactionStatus.PAID) throw new ConflictException('Only paid transactions can be refunded');
    const t = tx.tournament ? await this.tournaments.findById(tx.tournament).select('status').lean() : null;
    if (t && [TournamentStatus.ONGOING, TournamentStatus.COMPLETED].includes(t.status as any)) {
      throw new ConflictException('Refunds are not available after the tournament has started');
    }
    try {
      const r = await this.refunds.create({
        transaction: tx._id, user: tx.user, tournament: tx.tournament, amount: tx.amount - tx.refundedAmount, reason, requestedBy: user.sub,
      });
      return r.toObject();
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('A refund request is already open for this payment');
      throw err;
    }
  }

  listRefunds(q: { page: number; limit: number; status?: string }, userId?: string) {
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (userId) filter.user = new Types.ObjectId(userId);
    return paginate(this.refunds, filter, q, {
      populate: [{ path: 'user reviewedBy', select: 'username' }, { path: 'tournament', select: 'name' }, { path: 'transaction', select: 'amount razorpayPaymentId status' }],
    });
  }

  async reviewRefund(id: string, admin: JwtUser, action: 'approve' | 'reject', note?: string) {
    const r = await this.refunds.findById(id);
    if (!r) throw new NotFoundException('Refund not found');
    if (r.status !== RefundStatus.REQUESTED) throw new ConflictException('Refund already reviewed');
    const tx = await this.transactions.findById(r.transaction).select('+razorpaySignature');
    if (!tx || tx.status !== TransactionStatus.PAID && tx.status !== TransactionStatus.PARTIALLY_REFUNDED) {
      throw new ConflictException('Transaction is not refundable');
    }
    r.reviewedBy = new Types.ObjectId(admin.sub);
    r.reviewNote = note;
    if (action === 'reject') {
      r.status = RefundStatus.REJECTED;
      await r.save();
      await this.notifications.notify({ user: r.user, type: NotificationType.REFUND_UPDATE, title: 'Refund request declined', body: note, link: '/app/payments', email: true });
      await this.audit.log({ actor: admin, action: 'refund.rejected', targetType: 'refund', targetId: r._id, metadata: { note } });
      return r.toObject();
    }
    if (!tx.razorpayPaymentId) throw new ConflictException('Payment id missing; cannot refund');
    const res = await this.gateway.refund(tx.razorpayPaymentId, r.amount, { refundId: String(r._id) });
    r.status = RefundStatus.APPROVED;
    r.razorpayRefundId = res.id;
    await r.save();
    await this.audit.log({ actor: admin, action: 'refund.approved', targetType: 'refund', targetId: r._id, metadata: { amount: r.amount, razorpayRefundId: res.id }, severity: 'warning' });
    if (res.status === 'processed') await this.completeRefund(r, res.id);
    return r.toObject();
  }

  private async completeRefund(r: RefundDocument, razorpayRefundId: string) {
    r.status = RefundStatus.PROCESSED;
    r.razorpayRefundId = razorpayRefundId;
    r.processedAt = new Date();
    await r.save();
    const tx = await this.transactions.findByIdAndUpdate(r.transaction, { $inc: { refundedAmount: r.amount } }, { returnDocument: 'after' });
    if (tx) {
      tx.status = tx.refundedAmount >= tx.amount ? TransactionStatus.REFUNDED : TransactionStatus.PARTIALLY_REFUNDED;
      await tx.save();
      if (tx.registration) {
        const reg = await this.regs.findOneAndUpdate(
          { _id: tx.registration, status: { $in: [RegistrationStatus.CONFIRMED, RegistrationStatus.CANCELLED] } },
          { $set: { status: RegistrationStatus.REFUNDED } },
        );
        if (reg?.status === RegistrationStatus.CONFIRMED) {
          await this.tournaments.updateOne({ _id: reg.tournament, registeredCount: { $gt: 0 } }, { $inc: { registeredCount: -1 } });
        }
      }
    }
    await this.notifications.notify({
      user: r.user, type: NotificationType.REFUND_UPDATE, title: `Refund of ₹${(r.amount / 100).toFixed(2)} processed`,
      body: 'It can take 5-7 working days to reach your account.', link: '/app/payments', email: true,
    });
  }

  // ---------- prizes ----------

  async requestPrizes(tournamentId: string, user: JwtUser, canManage: boolean) {
    if (!canManage) throw new ForbiddenException('You do not manage this tournament');
    const t = await this.tournaments.findById(tournamentId).lean();
    if (!t) throw new NotFoundException('Tournament not found');
    if (t.status !== TournamentStatus.COMPLETED) throw new ConflictException('Prizes can be requested after the tournament is completed');
    if (!t.prizeSplits.length) throw new BadRequestException('This tournament has no prize splits configured');
    const created = [];
    for (const split of t.prizeSplits) {
      const standing = t.finalStandings.find((s) => s.placement === split.placement);
      if (!standing || split.amount <= 0) continue;
      const reg = await this.regs.findById(standing.registration).lean();
      if (!reg) continue;
      try {
        const p = await this.prizes.create({
          tournament: t._id, registration: reg._id, recipient: reg.user, placement: split.placement, amount: split.amount, requestedBy: user.sub,
        });
        created.push(p.toObject());
      } catch (err: any) {
        if (err?.code !== 11000) throw err;
      }
    }
    await this.audit.log({ actor: user, action: 'prize.requested', targetType: 'tournament', targetId: t._id, metadata: { count: created.length } });
    return created;
  }

  listPrizes(q: { page: number; limit: number; status?: string }, filter: Record<string, unknown> = {}) {
    if (q.status) filter.status = q.status;
    return paginate(this.prizes, filter, q, {
      populate: [{ path: 'recipient requestedBy approvedBy', select: 'username' }, { path: 'tournament', select: 'name' }],
    });
  }

  async reviewPrize(id: string, admin: JwtUser, dto: { action: 'approve' | 'reject' | 'mark_paid'; note?: string; payoutReference?: string; payoutMethod?: string }) {
    const p = await this.prizes.findById(id);
    if (!p) throw new NotFoundException('Prize record not found');
    if (dto.action === 'approve') {
      if (p.status !== PrizeStatus.REQUESTED) throw new ConflictException('Prize is not awaiting approval');
      p.status = PrizeStatus.APPROVED;
      p.approvedBy = new Types.ObjectId(admin.sub);
      p.approvedAt = new Date();
    } else if (dto.action === 'reject') {
      if (p.status === PrizeStatus.PAID) throw new ConflictException('Prize already paid');
      p.status = PrizeStatus.REJECTED;
    } else {
      if (p.status !== PrizeStatus.APPROVED) throw new ConflictException('Prize must be approved before it is marked paid');
      if (!dto.payoutReference) throw new BadRequestException('Payout reference (UTR / transfer id) is required');
      p.status = PrizeStatus.PAID;
      p.payoutReference = dto.payoutReference;
      p.payoutMethod = dto.payoutMethod;
      p.paidAt = new Date();
      await this.notifications.notify({
        user: p.recipient, type: NotificationType.SYSTEM, title: `Prize of ₹${(p.amount / 100).toFixed(2)} paid`,
        body: `Reference: ${dto.payoutReference}`, link: '/app/payments', email: true,
      });
    }
    p.note = dto.note ?? p.note;
    await p.save();
    await this.audit.log({ actor: admin, action: `prize.${dto.action}`, targetType: 'prize', targetId: p._id, metadata: { amount: p.amount, payoutReference: dto.payoutReference }, severity: 'warning' });
    return p.toObject();
  }

  // ---------- reports ----------

  listTransactions(q: { page: number; limit: number; status?: string; search?: string }) {
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.search) filter.$or = [{ razorpayOrderId: q.search }, { razorpayPaymentId: q.search }, { receipt: q.search }];
    return paginate(this.transactions, filter, q, { populate: [{ path: 'user', select: 'username email' }, { path: 'tournament', select: 'name' }] });
  }

  /** Revenue per tournament for one organizer (or all, for staff). */
  async financialReport(tournamentIds: Types.ObjectId[]) {
    const rows = await this.transactions.aggregate([
      { $match: { tournament: { $in: tournamentIds }, status: { $in: [TransactionStatus.PAID, TransactionStatus.REFUNDED, TransactionStatus.PARTIALLY_REFUNDED] } } },
      {
        $group: {
          _id: '$tournament', gross: { $sum: '$amount' }, refunded: { $sum: '$refundedAmount' },
          commission: { $sum: { $cond: [{ $eq: ['$status', TransactionStatus.REFUNDED] }, 0, '$commissionAmount'] } }, payments: { $sum: 1 },
        },
      },
      { $lookup: { from: 'tournaments', localField: '_id', foreignField: '_id', as: 't' } },
      { $unwind: '$t' },
      {
        $project: {
          tournament: { _id: '$t._id', name: '$t.name', status: '$t.status', entryFee: '$t.entryFee', prizePool: '$t.prizePool', registeredCount: '$t.registeredCount' },
          gross: 1, refunded: 1, commission: 1, payments: 1,
          net: { $subtract: [{ $subtract: ['$gross', '$refunded'] }, '$commission'] },
        },
      },
      { $sort: { gross: -1 } },
    ]);
    const prizeRows = await this.prizes.aggregate([
      { $match: { tournament: { $in: tournamentIds }, status: { $ne: PrizeStatus.REJECTED } } },
      { $group: { _id: '$status', amount: { $sum: '$amount' } } },
    ]);
    const totals = rows.reduce(
      (acc, r) => ({ gross: acc.gross + r.gross, refunded: acc.refunded + r.refunded, commission: acc.commission + r.commission, net: acc.net + r.net }),
      { gross: 0, refunded: 0, commission: 0, net: 0 },
    );
    return { totals, tournaments: rows, prizes: Object.fromEntries(prizeRows.map((p) => [p._id, p.amount])) };
  }
}
