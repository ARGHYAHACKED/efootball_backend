import { Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  AdminPermission, ApplicationStatus, MatchStatus, NotificationType, RegistrationStatus, Role, TournamentStatus,
} from '@kickoff/shared';
import { OrganizerApplication, type OrganizerApplicationDocument } from './schemas/organizer-application.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { TournamentRegistration, type TournamentRegistrationDocument } from '../registrations/schemas/registration.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { PaymentsService } from '../payments/payments.service.js';
import { TournamentsService } from '../tournaments/tournaments.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { escapeRegex, paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { APPLICATION_STATUSES, MATCH_STATUSES } from '../../common/utils/enums.js';

class ApplyDto {
  @IsString() @MinLength(2) @MaxLength(100) organizationName: string;
  @IsString() @MinLength(20) @MaxLength(2000) experience: string;
  @IsOptional() @IsString() @MaxLength(300) socialLinks?: string;
  @Matches(/^[6-9]\d{9}$/, { message: 'Enter a valid 10-digit Indian mobile number' }) contactPhone: string;
}
class ReviewApplicationDto {
  @IsIn(['approve', 'reject']) action: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
class AppQuery extends PaginationQuery {
  @IsOptional() @IsIn(APPLICATION_STATUSES) status?: string;
}
class OrgMatchQuery extends PaginationQuery {
  @IsOptional() @IsIn(MATCH_STATUSES) status?: string;
  @IsOptional() @IsString() tournament?: string;
}

@Injectable()
export class OrganizerService {
  constructor(
    @InjectModel(OrganizerApplication.name) private readonly apps: Model<OrganizerApplicationDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(TournamentRegistration.name) private readonly regs: Model<TournamentRegistrationDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    private readonly payments: PaymentsService,
    private readonly tournamentsService: TournamentsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async apply(user: JwtUser, dto: ApplyDto) {
    if (user.role !== Role.PLAYER) throw new ConflictException('You already have organizer access');
    try {
      const app = await this.apps.create({ ...dto, user: user.sub });
      const admins = await this.users.find({ role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }).select('_id').lean();
      await this.notifications.notifyMany(admins.map((a) => a._id), {
        type: NotificationType.ORGANIZER_APPLICATION, actor: user.sub, title: `${user.username} applied to become an organizer`, link: '/admin/organizers',
      });
      return app.toObject();
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('You already have a pending application');
      throw err;
    }
  }

  myApplication(userId: string) {
    return this.apps.findOne({ user: userId }).sort({ createdAt: -1 }).lean();
  }

  listApplications(q: AppQuery) {
    return paginate(this.apps, { status: q.status ?? ApplicationStatus.PENDING }, q, { populate: { path: 'user reviewedBy', select: 'username email createdAt' } });
  }

  async review(id: string, admin: JwtUser, dto: ReviewApplicationDto) {
    const app = await this.apps.findOneAndUpdate(
      { _id: id, status: ApplicationStatus.PENDING },
      { $set: { status: dto.action === 'approve' ? ApplicationStatus.APPROVED : ApplicationStatus.REJECTED, reviewedBy: admin.sub, reviewNote: dto.note, reviewedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!app) throw new NotFoundException('Application not found or already reviewed');
    if (dto.action === 'approve') {
      // Only upgrade players; never downgrade staff.
      await this.users.updateOne({ _id: app.user, role: Role.PLAYER }, { $set: { role: Role.ORGANIZER } });
    }
    await this.notifications.notify({
      user: app.user, type: NotificationType.ORGANIZER_APPLICATION,
      title: dto.action === 'approve' ? 'You are now a tournament organizer! 🎉' : 'Your organizer application was not approved',
      body: dto.note ?? (dto.action === 'approve' ? 'Sign out and back in, then open the Organizer dashboard.' : ''),
      link: dto.action === 'approve' ? '/organizer/dashboard' : '/app/settings', email: true,
    });
    await this.audit.log({ actor: admin, action: `organizer.application_${dto.action}d`, targetType: 'user', targetId: app.user, metadata: { note: dto.note } });
    return app.toObject();
  }

  private async managedIds(user: JwtUser) {
    const docs = await this.tournaments
      .find({ $or: [{ organizer: new Types.ObjectId(user.sub) }, { managers: new Types.ObjectId(user.sub) }] })
      .select('_id')
      .lean();
    return docs.map((d) => d._id);
  }

  async dashboard(user: JwtUser) {
    const ids = await this.managedIds(user);
    const [byStatus, participants, pendingResults, regTrend, finance, upcoming] = await Promise.all([
      this.tournaments.aggregate([{ $match: { _id: { $in: ids } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      this.regs.countDocuments({ tournament: { $in: ids }, status: RegistrationStatus.CONFIRMED }),
      this.matches.countDocuments({ tournament: { $in: ids }, status: { $in: [MatchStatus.PENDING_CONFIRMATION, MatchStatus.DISPUTED] } }),
      this.regs.aggregate([
        { $match: { tournament: { $in: ids }, status: RegistrationStatus.CONFIRMED, confirmedAt: { $gte: new Date(Date.now() - 30 * 86_400_000) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$confirmedAt', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      this.payments.financialReport(ids),
      this.tournaments.find({ _id: { $in: ids }, status: { $in: [TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.REGISTRATION_CLOSED, TournamentStatus.ONGOING] } })
        .sort({ startDate: 1 }).limit(5).select('name status startDate registeredCount maxParticipants entryFee').lean(),
    ]);
    const count = (s: string[]) => byStatus.filter((b) => s.includes(b._id)).reduce((a, b) => a + b.n, 0);
    return {
      totals: {
        tournaments: ids.length,
        active: count([TournamentStatus.ONGOING]),
        upcoming: count([TournamentStatus.UPCOMING, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.REGISTRATION_CLOSED]),
        completed: count([TournamentStatus.COMPLETED]),
        drafts: count([TournamentStatus.DRAFT, TournamentStatus.PENDING_APPROVAL]),
        participants,
        pendingResults,
        revenue: finance.totals.net,
        gross: finance.totals.gross,
      },
      statusBreakdown: byStatus.map((b) => ({ status: b._id, count: b.n })),
      registrationTrend: regTrend.map((r) => ({ date: r._id, count: r.n })),
      upcoming,
    };
  }

  async matches_(user: JwtUser, q: OrgMatchQuery) {
    const ids = await this.managedIds(user);
    const filter: Record<string, unknown> = { tournament: { $in: q.tournament ? ids.filter((i) => String(i) === q.tournament) : ids } };
    if (q.status) filter.status = q.status;
    return paginate(this.matches, filter, q, {
      sort: { updatedAt: -1 },
      populate: [{ path: 'sides.users', select: 'username' }, { path: 'tournament', select: 'name' }, { path: 'currentResult' }],
    });
  }

  async participants(user: JwtUser, q: PaginationQuery & { tournament?: string }) {
    const ids = await this.managedIds(user);
    const filter: Record<string, unknown> = { tournament: { $in: q.tournament ? ids.filter((i) => String(i) === q.tournament) : ids } };
    if (q.search) filter.$or = [{ displayName: { $regex: escapeRegex(q.search), $options: 'i' } }, { teamName: { $regex: escapeRegex(q.search), $options: 'i' } }];
    return paginate(this.regs, filter, q, {
      populate: [{ path: 'user partner', select: 'username email' }, { path: 'tournament', select: 'name status' }, { path: 'transaction', select: 'amount status' }],
    });
  }

  async finance(user: JwtUser) {
    const ids = await this.managedIds(user);
    return this.payments.financialReport(ids);
  }

  async requestPrizes(id: string, user: JwtUser) {
    const t = await this.tournaments.findById(id).select('organizer managers').lean();
    if (!t) throw new NotFoundException('Tournament not found');
    return this.payments.requestPrizes(id, user, this.tournamentsService.canManage(t, user));
  }

  async prizes(user: JwtUser, q: PaginationQuery & { status?: string }) {
    const ids = await this.managedIds(user);
    return this.payments.listPrizes(q, { tournament: { $in: ids } });
  }
}

class OrgParticipantQuery extends PaginationQuery {
  @IsOptional() @IsString() tournament?: string;
}

@ApiTags('organizer')
@ApiBearerAuth()
@Controller({ path: 'organizer', version: '1' })
export class OrganizerController {
  constructor(private readonly service: OrganizerService) {}

  @Post('applications') apply(@CurrentUser() u: JwtUser, @Body() dto: ApplyDto) { return this.service.apply(u, dto); }
  @Get('applications/mine') mine(@CurrentUser() u: JwtUser) { return this.service.myApplication(u.sub); }

  @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.ORGANIZERS) @Get('applications')
  list(@Query() q: AppQuery) { return this.service.listApplications(q); }
  @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.ORGANIZERS) @Post('applications/:id/review')
  review(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewApplicationDto) { return this.service.review(id, u, dto); }

  @Roles(Role.ORGANIZER) @Get('dashboard') dashboard(@CurrentUser() u: JwtUser) { return this.service.dashboard(u); }
  @Roles(Role.ORGANIZER) @Get('matches') matches(@CurrentUser() u: JwtUser, @Query() q: OrgMatchQuery) { return this.service.matches_(u, q); }
  @Roles(Role.ORGANIZER) @Get('participants') participants(@CurrentUser() u: JwtUser, @Query() q: OrgParticipantQuery) { return this.service.participants(u, q); }
  @Roles(Role.ORGANIZER) @Get('finance') finance(@CurrentUser() u: JwtUser) { return this.service.finance(u); }
  @Roles(Role.ORGANIZER) @Get('prizes') prizes(@CurrentUser() u: JwtUser, @Query() q: PaginationQuery) { return this.service.prizes(u, q); }
  @Roles(Role.ORGANIZER) @Post('tournaments/:id/prizes')
  requestPrizes(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.requestPrizes(id, u); }
}

@Module({ controllers: [OrganizerController], providers: [OrganizerService] })
export class OrganizerModule {}
