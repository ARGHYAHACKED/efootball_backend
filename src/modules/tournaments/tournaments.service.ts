import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isValidObjectId, Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  MatchStatus, NotificationType, RefundStatus, RegistrationStatus, ROLE_RANK, Role, TournamentFormat, TournamentStatus, TransactionStatus,
} from '@kickoff/shared';
import { Tournament, TournamentMatch, type TournamentDocument, type TournamentMatchDocument } from './schemas/tournament.schema.js';
import { TournamentRegistration, type TournamentRegistrationDocument } from '../registrations/schemas/registration.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { Refund, Transaction, type RefundDocument, type TransactionDocument } from '../payments/schemas/payment.schemas.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { AuditService } from '../audit/audit.service.js';
import { escapeRegex, paginate } from '../../common/utils/pagination.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';
import type { CreateTournamentDto, TournamentListQuery, UpdateTournamentDto } from './dto/tournament.dto.js';

const PUBLIC_STATUSES = [
  TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.REGISTRATION_CLOSED,
  TournamentStatus.ONGOING, TournamentStatus.COMPLETED, TournamentStatus.CANCELLED,
];
const EDITABLE = [TournamentStatus.DRAFT, TournamentStatus.PENDING_APPROVAL, TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.REGISTRATION_CLOSED];

export function scheduleStatus(t: Pick<Tournament, 'registrationStart' | 'registrationDeadline'>, now = new Date()) {
  if (now < new Date(t.registrationStart)) return TournamentStatus.UPCOMING;
  if (now < new Date(t.registrationDeadline)) return TournamentStatus.REGISTRATION_OPEN;
  return TournamentStatus.REGISTRATION_CLOSED;
}

function slugify(name: string) {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}-${new Types.ObjectId().toString().slice(-6)}`;
}

@Injectable()
export class TournamentsService {
  private readonly logger = new Logger(TournamentsService.name);

  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(TournamentMatch.name) private readonly tMatches: Model<TournamentMatchDocument>,
    @InjectModel(TournamentRegistration.name) private readonly regs: Model<TournamentRegistrationDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(Transaction.name) private readonly transactions: Model<TransactionDocument>,
    @InjectModel(Refund.name) private readonly refunds: Model<RefundDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  isStaff(user?: JwtUser) {
    return Boolean(user && ROLE_RANK[user.role] >= ROLE_RANK[Role.ADMIN]);
  }

  canManage(t: Pick<Tournament, 'organizer' | 'managers'>, user?: JwtUser) {
    if (!user) return false;
    if (this.isStaff(user)) return true;
    return String(t.organizer) === user.sub || (t.managers ?? []).some((m) => String(m) === user.sub);
  }

  async findManageable(id: string, user: JwtUser) {
    const t = await this.tournaments.findById(id);
    if (!t) throw new NotFoundException('Tournament not found');
    if (!this.canManage(t, user)) throw new ForbiddenException('You do not manage this tournament');
    return t;
  }

  private validateDates(d: { registrationStart: Date | string; registrationDeadline: Date | string; startDate: Date | string }) {
    const rs = new Date(d.registrationStart).getTime();
    const rd = new Date(d.registrationDeadline).getTime();
    const sd = new Date(d.startDate).getTime();
    if (!(rs < rd)) throw new BadRequestException('Registration deadline must be after registration start');
    if (!(rd <= sd)) throw new BadRequestException('Tournament start must be on or after the registration deadline');
  }

  private validateMoney(d: { prizePool: number; prizeSplits?: { placement: number; amount: number }[] }) {
    const splits = d.prizeSplits ?? [];
    const total = splits.reduce((s, p) => s + p.amount, 0);
    if (total > d.prizePool) throw new BadRequestException('Prize splits exceed the prize pool');
    if (new Set(splits.map((s) => s.placement)).size !== splits.length) throw new BadRequestException('Duplicate prize placements');
  }

  async create(user: JwtUser, dto: CreateTournamentDto) {
    this.validateDates(dto);
    this.validateMoney(dto);
    if (dto.format === TournamentFormat.GROUP_KNOCKOUT && dto.maxParticipants < 6) {
      throw new BadRequestException('Group + knockout needs at least 6 participants');
    }
    const t = await this.tournaments.create({
      ...dto,
      slug: slugify(dto.name),
      organizer: user.sub,
      status: TournamentStatus.DRAFT,
    });
    await this.audit.log({ actor: user, action: 'tournament.created', targetType: 'tournament', targetId: t._id, metadata: { entryFee: dto.entryFee, prizePool: dto.prizePool } });
    return t.toObject();
  }

  async update(id: string, user: JwtUser, dto: UpdateTournamentDto) {
    const t = await this.findManageable(id, user);
    if (!EDITABLE.includes(t.status as any)) throw new ConflictException('Tournament can no longer be edited');
    const hasRegs = t.registeredCount > 0 || (await this.regs.exists({ tournament: t._id, status: { $in: [RegistrationStatus.CONFIRMED, RegistrationStatus.PENDING_PAYMENT] } }));
    if (hasRegs) {
      if (dto.entryFee != null && dto.entryFee !== t.entryFee) throw new ConflictException('Entry fee cannot change once players have registered');
      if (dto.format && dto.format !== t.format) throw new ConflictException('Format cannot change once players have registered');
      if (dto.maxParticipants != null && dto.maxParticipants < t.registeredCount) throw new ConflictException('Cannot go below the current number of registrations');
    }
    if (t.bracketGenerated) throw new ConflictException('Bracket already generated');
    const merged = { ...t.toObject(), ...dto };
    this.validateDates(merged);
    this.validateMoney(merged as any);
    Object.assign(t, dto);
    // Re-derive the live status if dates changed on a published tournament.
    if ([TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.REGISTRATION_CLOSED].includes(t.status as any)) {
      t.status = scheduleStatus(t);
    }
    await t.save();
    await this.audit.log({ actor: user, action: 'tournament.updated', targetType: 'tournament', targetId: t._id, metadata: { fields: Object.keys(dto) } });
    return t.toObject();
  }

  /** Organizer submits a draft: goes to admin approval (or straight live for admins / when approval is off). */
  async submit(id: string, user: JwtUser) {
    const t = await this.findManageable(id, user);
    if (t.status !== TournamentStatus.DRAFT) throw new ConflictException('Only drafts can be submitted');
    this.validateDates(t);
    if (new Date(t.registrationDeadline) < new Date()) throw new BadRequestException('Registration deadline is in the past');
    const s = await this.settings.get();
    if (this.isStaff(user) || !s.tournamentApprovalRequired) {
      t.status = scheduleStatus(t);
      t.approvedBy = new Types.ObjectId(user.sub);
      t.approvedAt = new Date();
    } else {
      t.status = TournamentStatus.PENDING_APPROVAL;
      const admins = await this.users.find({ role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }).select('_id').lean();
      await this.notifications.notifyMany(admins.map((a) => a._id), {
        type: NotificationType.SYSTEM, title: `Tournament awaiting approval: ${t.name}`, link: '/admin/tournaments?status=pending_approval',
      });
    }
    await t.save();
    return t.toObject();
  }

  async review(id: string, admin: JwtUser, action: 'approve' | 'reject', reason?: string) {
    const t = await this.tournaments.findById(id);
    if (!t) throw new NotFoundException('Tournament not found');
    if (t.status !== TournamentStatus.PENDING_APPROVAL) throw new ConflictException('Tournament is not awaiting approval');
    if (action === 'approve') {
      t.status = scheduleStatus(t);
      t.approvedBy = new Types.ObjectId(admin.sub);
      t.approvedAt = new Date();
      t.rejectionReason = undefined;
    } else {
      if (!reason) throw new BadRequestException('A reason is required to reject');
      t.status = TournamentStatus.DRAFT;
      t.rejectionReason = reason;
    }
    await t.save();
    await this.notifications.notify({
      user: t.organizer, type: NotificationType.SYSTEM,
      title: action === 'approve' ? `"${t.name}" was approved and is now live` : `"${t.name}" needs changes`,
      body: reason, link: `/organizer/tournaments/${t._id}`, email: true,
    });
    await this.audit.log({ actor: admin, action: `tournament.${action}d`, targetType: 'tournament', targetId: t._id, metadata: { reason } });
    return t.toObject();
  }

  /** Close registration early (organizer) so the bracket can be generated. */
  async closeRegistration(id: string, user: JwtUser) {
    const t = await this.findManageable(id, user);
    if (![TournamentStatus.REGISTRATION_OPEN, TournamentStatus.UPCOMING].includes(t.status as any)) throw new ConflictException('Registration is not open');
    t.status = TournamentStatus.REGISTRATION_CLOSED;
    await t.save();
    // Abandon unpaid registrations.
    await this.regs.updateMany({ tournament: t._id, status: RegistrationStatus.PENDING_PAYMENT }, { $set: { status: RegistrationStatus.CANCELLED, cancelledAt: new Date() } });
    return t.toObject();
  }

  async cancel(id: string, user: JwtUser, reason: string) {
    const t = await this.findManageable(id, user);
    if ([TournamentStatus.COMPLETED, TournamentStatus.CANCELLED].includes(t.status as any)) throw new ConflictException('Tournament already finished');
    t.status = TournamentStatus.CANCELLED;
    t.cancelledReason = reason;
    await t.save();
    await this.matches.updateMany({ tournament: t._id, status: { $ne: MatchStatus.CONFIRMED } }, { $set: { status: MatchStatus.CANCELLED } });

    const regs = await this.regs.find({ tournament: t._id, status: { $in: [RegistrationStatus.CONFIRMED, RegistrationStatus.PENDING_PAYMENT] } }).lean();
    const paidTx = await this.transactions.find({ tournament: t._id, status: TransactionStatus.PAID }).lean();
    // Paid entries get refund requests automatically for admin processing.
    for (const tx of paidTx) {
      try {
        await this.refunds.create({
          transaction: tx._id, user: tx.user, tournament: t._id, amount: tx.amount - (tx.refundedAmount ?? 0),
          reason: `Tournament cancelled: ${reason}`, requestedBy: user.sub, status: RefundStatus.REQUESTED,
        });
      } catch (err: any) {
        if (err?.code !== 11000) throw err;
      }
    }
    await this.regs.updateMany({ _id: { $in: regs.map((r) => r._id) } }, { $set: { status: RegistrationStatus.CANCELLED, cancelledAt: new Date() } });
    await this.notifications.notifyMany(regs.flatMap((r) => (r.partner ? [r.user, r.partner] : [r.user])), {
      type: NotificationType.SYSTEM, title: `${t.name} has been cancelled`,
      body: `${reason}${paidTx.length ? '\nEntry fees will be refunded to your original payment method.' : ''}`,
      link: `/tournaments/${t._id}`, email: true,
    });
    await this.audit.log({ actor: user, action: 'tournament.cancelled', targetType: 'tournament', targetId: t._id, metadata: { reason, refundsCreated: paidTx.length }, severity: 'warning' });
    return t.toObject();
  }

  async setFeatured(id: string, admin: JwtUser, featured: boolean) {
    const t = await this.tournaments.findByIdAndUpdate(id, { $set: { featured } }, { returnDocument: 'after' });
    if (!t) throw new NotFoundException('Tournament not found');
    await this.audit.log({ actor: admin, action: 'tournament.featured', targetType: 'tournament', targetId: t._id, metadata: { featured } });
    return t.toObject();
  }

  async setManagers(id: string, user: JwtUser, userIds: string[]) {
    const t = await this.findManageable(id, user);
    if (String(t.organizer) !== user.sub && !this.isStaff(user)) throw new ForbiddenException('Only the owner can change managers');
    const valid = await this.users.find({ _id: { $in: userIds }, role: { $in: [Role.ORGANIZER, Role.ADMIN, Role.SUPER_ADMIN] } }).select('_id').lean();
    if (valid.length !== new Set(userIds).size) throw new BadRequestException('Managers must be approved organizers');
    t.managers = valid.map((v) => v._id);
    await t.save();
    return t.toObject();
  }

  async scheduleMatch(tmId: string, user: JwtUser, when: string) {
    const tm = await this.tMatches.findById(tmId);
    if (!tm) throw new NotFoundException('Fixture not found');
    await this.findManageable(String(tm.tournament), user);
    if (tm.status === MatchStatus.CONFIRMED) throw new ConflictException('Fixture already played');
    tm.scheduledAt = new Date(when);
    await tm.save();
    if (tm.match) {
      const m = await this.matches.findByIdAndUpdate(tm.match, { $set: { scheduledAt: tm.scheduledAt } }, { returnDocument: 'after' }).lean();
      if (m) {
        await this.notifications.notifyMany(m.participants, {
          type: NotificationType.MATCH_SCHEDULED, title: 'Your tournament match has been scheduled',
          body: tm.scheduledAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST', link: `/app/matches/${m._id}`,
        });
      }
    }
    return tm.toObject();
  }

  list(q: TournamentListQuery) {
    const filter: Record<string, unknown> = { status: q.status ?? { $in: PUBLIC_STATUSES.filter((s) => s !== TournamentStatus.CANCELLED) } };
    if (q.status && !PUBLIC_STATUSES.includes(q.status as any)) filter.status = { $in: [] };
    if (q.platform) filter.platform = q.platform;
    if (q.format) filter.format = q.format;
    if (q.fee === 'free') filter.entryFee = 0;
    if (q.fee === 'paid') filter.entryFee = { $gt: 0 };
    if (q.featured) filter.featured = true;
    if (q.search) filter.name = { $regex: escapeRegex(q.search), $options: 'i' };
    return paginate(this.tournaments, filter, q, {
      sort: { featured: -1, startDate: 1 },
      populate: { path: 'organizer', select: 'username' },
      select: '-rules',
    });
  }

  /** Organizer's own (and managed) tournaments, or every tournament for staff. */
  listManaged(user: JwtUser, q: TournamentListQuery, allForStaff = false) {
    const filter: Record<string, unknown> = allForStaff && this.isStaff(user)
      ? {}
      : { $or: [{ organizer: new Types.ObjectId(user.sub) }, { managers: new Types.ObjectId(user.sub) }] };
    if (q.status) filter.status = q.status;
    if (q.search) filter.name = { $regex: escapeRegex(q.search), $options: 'i' };
    return paginate(this.tournaments, filter, q, { sort: { createdAt: -1 }, populate: { path: 'organizer', select: 'username' } });
  }

  async get(idOrSlug: string, user?: JwtUser) {
    const t = await this.tournaments
      .findOne(isValidObjectId(idOrSlug) ? { _id: idOrSlug } : { slug: idOrSlug })
      .populate('organizer', 'username')
      .populate('managers', 'username')
      .populate('winner', 'displayName user partner')
      .populate('finalStandings.registration', 'displayName user partner')
      .lean();
    if (!t) throw new NotFoundException('Tournament not found');
    const managerIds = ((t.managers ?? []) as any[]).map((m) => m?._id ?? m);
    const manage = this.canManage({ organizer: (t.organizer as any)._id, managers: managerIds }, user);
    if (!PUBLIC_STATUSES.includes(t.status as any) && !manage) throw new NotFoundException('Tournament not found');
    let myRegistration = null;
    if (user) {
      myRegistration = await this.regs
        .findOne({ tournament: t._id, $or: [{ user: user.sub }, { partner: user.sub }], status: { $in: [RegistrationStatus.CONFIRMED, RegistrationStatus.PENDING_PAYMENT] } })
        .lean();
    }
    return { ...t, viewer: { canManage: manage, registration: myRegistration } };
  }

  participants(id: string) {
    return this.regs
      .find({ tournament: id, status: RegistrationStatus.CONFIRMED })
      .sort({ seed: 1, confirmedAt: 1 })
      .populate('user partner', 'username')
      .lean();
  }

  /** Lifecycle transitions driven by the clock. */
  @Cron(CronExpression.EVERY_MINUTE)
  async tick() {
    const now = new Date();
    const opened = await this.tournaments.updateMany(
      { status: TournamentStatus.UPCOMING, registrationStart: { $lte: now }, registrationDeadline: { $gt: now } },
      { $set: { status: TournamentStatus.REGISTRATION_OPEN } },
    );
    const toClose = await this.tournaments.find({ status: { $in: [TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN] }, registrationDeadline: { $lte: now } }).select('_id').lean();
    if (toClose.length) {
      await this.tournaments.updateMany({ _id: { $in: toClose.map((t) => t._id) } }, { $set: { status: TournamentStatus.REGISTRATION_CLOSED } });
      await this.regs.updateMany(
        { tournament: { $in: toClose.map((t) => t._id) }, status: RegistrationStatus.PENDING_PAYMENT },
        { $set: { status: RegistrationStatus.CANCELLED, cancelledAt: now } },
      );
    }
    // Reminders: tournaments starting within the next hour that were not reminded yet are handled by a flag-free window query.
    const soon = await this.tournaments
      .find({ status: TournamentStatus.ONGOING, startDate: { $gt: new Date(now.getTime() + 59 * 60_000), $lte: new Date(now.getTime() + 60 * 60_000) } })
      .select('_id name')
      .lean();
    for (const t of soon) {
      const regs = await this.regs.find({ tournament: t._id, status: RegistrationStatus.CONFIRMED }).lean();
      await this.notifications.notifyMany(regs.flatMap((r) => (r.partner ? [r.user, r.partner] : [r.user])), {
        type: NotificationType.TOURNAMENT_REMINDER, title: `${t.name} starts in 1 hour`, link: `/app/tournaments/${t._id}`,
      });
    }
    if (opened.modifiedCount || toClose.length) this.logger.log(`Tournament status tick: opened ${opened.modifiedCount}, closed ${toClose.length}`);
  }
}
