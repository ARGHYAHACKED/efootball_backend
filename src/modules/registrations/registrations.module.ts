import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Logger, Module,
  NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';
import {
  AccountStatus, NotificationType, RefundStatus, RegistrationStatus, Role, TournamentFormat, TournamentStatus, TransactionStatus, USERNAME_REGEX,
} from '@kickoff/shared';
import { TournamentRegistration, type TournamentRegistrationDocument } from './schemas/registration.schema.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { Refund, Transaction, type RefundDocument, type TransactionDocument } from '../payments/schemas/payment.schemas.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { PaymentsService } from '../payments/payments.service.js';
import { TournamentsService } from '../tournaments/tournaments.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import { CurrentUser, Roles, type JwtUser, PlayerAccount } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { REGISTRATION_STATUSES } from '../../common/utils/enums.js';

class RegisterDto {
  @IsOptional() @Matches(USERNAME_REGEX) partnerUsername?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) teamName?: string;
}
class RemoveDto {
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
}
class RegListQuery extends PaginationQuery {
  @IsOptional() @IsIn(REGISTRATION_STATUSES) status?: string;
}

const ACTIVE = [RegistrationStatus.PENDING_PAYMENT, RegistrationStatus.CONFIRMED];

@Injectable()
export class RegistrationsService {
  private readonly logger = new Logger(RegistrationsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(TournamentRegistration.name) private readonly regs: Model<TournamentRegistrationDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(Transaction.name) private readonly transactions: Model<TransactionDocument>,
    @InjectModel(Refund.name) private readonly refunds: Model<RefundDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    private readonly payments: PaymentsService,
    private readonly tournamentsService: TournamentsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    events: DomainEvents,
  ) {
    events.on('payment.captured', ({ transactionId }) => this.onPaymentCaptured(transactionId));
  }

  private async eligibility(t: TournamentDocument, userId: string) {
    const p = await this.profiles.findOne({ user: userId }).select('elo state profileCompleted username').lean();
    if (!p?.profileCompleted) throw new BadRequestException('Complete your profile (name, state, platform and eFootball ID) before registering');
    if (t.minElo && p.elo < t.minElo) throw new ForbiddenException(`Requires ELO ${t.minElo}+ (yours: ${p.elo})`);
    if (t.stateRestriction && p.state !== t.stateRestriction) throw new ForbiddenException(`Open only to players from ${t.stateRestriction}`);
    return p;
  }

  async register(tournamentId: string, user: JwtUser, dto: RegisterDto) {
    const s = await this.settings.get();
    if (!s.registrationsEnabled) throw new ConflictException('Registrations are temporarily disabled');
    const t = await this.tournaments.findById(tournamentId);
    if (!t) throw new NotFoundException('Tournament not found');
    if (t.status !== TournamentStatus.REGISTRATION_OPEN) throw new ConflictException('Registration is not open');
    if (t.registeredCount >= t.maxParticipants) throw new ConflictException('Tournament is full');
    if (String(t.organizer) === user.sub) throw new ForbiddenException('Organizers cannot enter their own tournament');
    const me = await this.eligibility(t, user.sub);

    let partner: { _id: Types.ObjectId; username: string } | null = null;
    if (t.format === TournamentFormat.DUO_KNOCKOUT) {
      if (!dto.partnerUsername) throw new BadRequestException('2v2 tournaments require a partner username');
      const pu = await this.users.findOne({ usernameLower: dto.partnerUsername.toLowerCase(), status: AccountStatus.ACTIVE, isHost: { $ne: true } }).select('username').lean();
      if (!pu) throw new NotFoundException('Partner not found');
      if (String(pu._id) === user.sub) throw new BadRequestException('You cannot partner with yourself');
      await this.eligibility(t, String(pu._id));
      partner = pu;
    }
    // Neither player may already be in another active entry for this tournament (as captain or partner).
    const people = [new Types.ObjectId(user.sub), ...(partner ? [partner._id] : [])];
    const clash = await this.regs.exists({ tournament: t._id, status: { $in: ACTIVE }, $or: [{ user: { $in: people } }, { partner: { $in: people } }] });
    if (clash) throw new ConflictException(partner ? 'You or your partner are already registered' : 'You are already registered');

    const displayName = partner ? (dto.teamName ?? `${me.username} & ${partner.username}`) : me.username;
    let reg: TournamentRegistrationDocument;
    try {
      reg = await this.regs.create({
        tournament: t._id, user: user.sub, partner: partner?._id, teamName: dto.teamName, displayName,
        status: RegistrationStatus.PENDING_PAYMENT,
      });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('You are already registered');
      throw err;
    }

    if (t.entryFee === 0) {
      const confirmed = await this.confirm(reg._id);
      if (!confirmed) {
        await reg.deleteOne();
        throw new ConflictException('Tournament just filled up');
      }
      return { registration: await this.regs.findById(reg._id).lean(), payment: null };
    }
    try {
      const order = await this.payments.createEntryOrder(user, t, reg._id);
      return { registration: reg.toObject(), payment: order };
    } catch (err) {
      await reg.deleteOne();
      throw err;
    }
  }

  /** Confirm a registration and take a seat atomically (transaction). Returns false if full/closed. */
  private async confirm(regId: Types.ObjectId): Promise<boolean> {
    const session = await this.connection.startSession();
    let ok = false;
    try {
      await session.withTransaction(async () => {
        const reg = await this.regs.findOne({ _id: regId, status: RegistrationStatus.PENDING_PAYMENT }).session(session);
        if (!reg) return;
        const seat = await this.tournaments.findOneAndUpdate(
          { _id: reg.tournament, status: TournamentStatus.REGISTRATION_OPEN, $expr: { $lt: ['$registeredCount', '$maxParticipants'] } },
          { $inc: { registeredCount: 1 } },
          { returnDocument: 'after', session },
        );
        if (!seat) return;
        reg.status = RegistrationStatus.CONFIRMED;
        reg.confirmedAt = new Date();
        await reg.save({ session });
        ok = true;
      });
    } finally {
      await session.endSession();
    }
    if (ok) {
      const reg = await this.regs.findById(regId).populate('tournament', 'name').lean();
      const users = reg?.partner ? [reg.user, reg.partner] : [reg!.user];
      await this.notifications.notifyMany(users, {
        type: NotificationType.TOURNAMENT_REGISTERED, title: `You're registered for ${(reg!.tournament as any).name}`,
        link: `/app/tournaments/${(reg!.tournament as any)._id}`, email: true,
      });
    }
    return ok;
  }

  private async onPaymentCaptured(transactionId: string) {
    const tx = await this.transactions.findById(transactionId);
    if (!tx?.registration) return;
    const ok = await this.confirm(tx.registration);
    if (ok) {
      await this.notifications.notify({
        user: tx.user, type: NotificationType.PAYMENT_CONFIRMED, title: `Payment of ₹${(tx.amount / 100).toFixed(2)} received`,
        link: `/app/payments`,
      });
      return;
    }
    const reg = await this.regs.findById(tx.registration).lean();
    if (reg?.status === RegistrationStatus.CONFIRMED) return; // already confirmed earlier (idempotent)
    // Paid but no seat (full/closed/cancelled): cancel and queue an automatic refund.
    await this.regs.updateOne({ _id: tx.registration }, { $set: { status: RegistrationStatus.CANCELLED, cancelledAt: new Date() } });
    try {
      await this.refunds.create({
        transaction: tx._id, user: tx.user, tournament: tx.tournament, amount: tx.amount,
        reason: 'Payment received after the tournament filled or closed', requestedBy: tx.user, status: RefundStatus.REQUESTED,
      });
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }
    await this.notifications.notify({
      user: tx.user, type: NotificationType.REFUND_UPDATE, title: 'Registration could not be completed',
      body: 'The tournament filled up before your payment arrived. A full refund has been queued.', link: '/app/payments', email: true,
    });
    await this.audit.log({ action: 'registration.paid_without_seat', targetType: 'transaction', targetId: tx._id, severity: 'warning' });
  }

  /** Retry checkout for an unpaid registration (e.g. user closed the payment window). */
  async retryPayment(regId: string, user: JwtUser) {
    const reg = await this.regs.findById(regId);
    if (!reg || String(reg.user) !== user.sub) throw new NotFoundException('Registration not found');
    if (reg.status !== RegistrationStatus.PENDING_PAYMENT) throw new ConflictException('Registration is not awaiting payment');
    const t = await this.tournaments.findById(reg.tournament);
    if (!t || t.status !== TournamentStatus.REGISTRATION_OPEN) throw new ConflictException('Registration is closed');
    return this.payments.createEntryOrder(user, t, reg._id);
  }

  async withdraw(regId: string, user: JwtUser) {
    const reg = await this.regs.findById(regId);
    if (!reg || (String(reg.user) !== user.sub && String(reg.partner) !== user.sub)) throw new NotFoundException('Registration not found');
    const t = await this.tournaments.findById(reg.tournament).lean();
    if (!t) throw new NotFoundException();
    if (![TournamentStatus.REGISTRATION_OPEN, TournamentStatus.UPCOMING].includes(t.status as any)) {
      throw new ConflictException('You can only withdraw while registration is open');
    }
    return this.cancelRegistration(reg, user, 'Withdrawn by player');
  }

  /** Organizer removes a participant before the tournament starts. */
  async remove(regId: string, user: JwtUser, reason: string) {
    const reg = await this.regs.findById(regId);
    if (!reg) throw new NotFoundException('Registration not found');
    const t = await this.tournamentsService.findManageable(String(reg.tournament), user);
    if (t.bracketGenerated) throw new ConflictException('Participants cannot be removed after the bracket is generated');
    const res = await this.cancelRegistration(reg, user, reason);
    await this.notifications.notifyMany(reg.partner ? [reg.user, reg.partner] : [reg.user], {
      type: NotificationType.SYSTEM, title: `You were removed from ${t.name}`, body: reason, link: `/tournaments/${t._id}`, email: true,
    });
    await this.audit.log({ actor: user, action: 'registration.removed', targetType: 'registration', targetId: reg._id, metadata: { reason } });
    return res;
  }

  private async cancelRegistration(reg: TournamentRegistrationDocument, actor: JwtUser, reason: string) {
    const prev = reg.status;
    if (!ACTIVE.includes(prev as any)) throw new ConflictException('Registration is not active');
    const updated = await this.regs.findOneAndUpdate(
      { _id: reg._id, status: prev },
      { $set: { status: RegistrationStatus.CANCELLED, cancelledAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new ConflictException('Registration changed, please refresh');
    if (prev === RegistrationStatus.CONFIRMED) {
      await this.tournaments.updateOne({ _id: reg.tournament, registeredCount: { $gt: 0 } }, { $inc: { registeredCount: -1 } });
    }
    let refundQueued = false;
    const tx = reg.transaction ? await this.transactions.findById(reg.transaction).lean() : null;
    if (tx?.status === TransactionStatus.PAID) {
      try {
        await this.refunds.create({ transaction: tx._id, user: tx.user, tournament: tx.tournament, amount: tx.amount - (tx.refundedAmount ?? 0), reason, requestedBy: actor.sub });
        refundQueued = true;
      } catch (err: any) {
        if (err?.code !== 11000) throw err;
      }
    }
    return { ok: true, refundQueued };
  }

  mine(userId: string, q: RegListQuery) {
    const filter: Record<string, unknown> = { $or: [{ user: new Types.ObjectId(userId) }, { partner: new Types.ObjectId(userId) }] };
    if (q.status) filter.status = q.status;
    return paginate(this.regs, filter, q, {
      populate: [{ path: 'tournament', select: 'name slug status startDate entryFee prizePool format platform bannerUrl registeredCount maxParticipants' }, { path: 'partner user', select: 'username' }],
    });
  }

  async forTournament(tournamentId: string, user: JwtUser, q: RegListQuery) {
    await this.tournamentsService.findManageable(tournamentId, user);
    const filter: Record<string, unknown> = { tournament: new Types.ObjectId(tournamentId) };
    if (q.status) filter.status = q.status;
    return paginate(this.regs, filter, q, {
      sort: { seed: 1, createdAt: 1 },
      populate: [{ path: 'user partner', select: 'username email' }, { path: 'transaction', select: 'amount status razorpayPaymentId paidAt' }],
    });
  }
}

@ApiTags('registrations')
@ApiBearerAuth()
@Controller({ version: '1' })
export class RegistrationsController {
  constructor(private readonly service: RegistrationsService) {}

  @PlayerAccount()
  @Post('tournaments/:id/register')
  register(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: RegisterDto) {
    return this.service.register(id, u, dto);
  }

  @Roles(Role.ORGANIZER)
  @Get('tournaments/:id/registrations')
  list(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Query() q: RegListQuery) {
    return this.service.forTournament(id, u, q);
  }

  @Get('registrations/mine')
  mine(@CurrentUser() u: JwtUser, @Query() q: RegListQuery) {
    return this.service.mine(u.sub, q);
  }

  @Post('registrations/:id/pay')
  pay(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.retryPayment(id, u);
  }

  @Post('registrations/:id/withdraw')
  withdraw(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.withdraw(id, u);
  }

  @Roles(Role.ORGANIZER)
  @Delete('registrations/:id')
  remove(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: RemoveDto) {
    return this.service.remove(id, u, dto.reason);
  }
}

@Module({ controllers: [RegistrationsController], providers: [RegistrationsService], exports: [RegistrationsService] })
export class RegistrationsModule {}
