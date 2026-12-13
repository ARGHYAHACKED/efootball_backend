import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, AdminPermission, NotificationType, ROLE_RANK, Role } from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Session, type SessionDocument } from '../auth/schemas/session.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { Transaction, type TransactionDocument } from '../payments/schemas/payment.schemas.js';
import { Report, type ReportDocument } from '../reports/schemas/report.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { escapeRegex, paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { ACCOUNT_STATUSES, ROLES_LIST } from '../../common/utils/enums.js';

class UserQuery extends PaginationQuery {
  @IsOptional() @IsIn(ROLES_LIST) role?: string;
  @IsOptional() @IsIn(ACCOUNT_STATUSES) status?: string;
}
class StatusDto {
  @IsIn(['active', 'suspended', 'banned']) status: 'active' | 'suspended' | 'banned';
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) reason?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days?: number;
}
class RevokeDto {
  @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

@Injectable()
export class AdminService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Session.name) private readonly sessions: Model<SessionDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(Transaction.name) private readonly transactions: Model<TransactionDocument>,
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async listUsers(q: UserQuery) {
    // Platform host accounts are managed in Super Admin → Bot Users, not here.
    const filter: Record<string, unknown> = { isHost: { $ne: true } };
    if (q.role) filter.role = q.role;
    if (q.status) filter.status = q.status;
    if (q.search) {
      const rx = { $regex: escapeRegex(q.search), $options: 'i' };
      filter.$or = [{ username: rx }, { email: rx }];
    }
    const page = await paginate<any>(this.users, filter, q, { select: 'email username role status statusReason suspendedUntil emailVerified lastLoginAt createdAt permissions' });
    const profiles = await this.profiles.find({ user: { $in: page.items.map((u) => u._id) } }).select('user elo state avatarUrl competitive casual').lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    return { ...page, items: page.items.map((u) => ({ ...u, profile: byUser.get(String(u._id)) })) };
  }

  async userDetail(id: string) {
    const user = await this.users.findById(id).lean();
    if (!user) throw new NotFoundException('User not found');
    const [profile, matches, tournaments, payments, reportsAgainst, sessions] = await Promise.all([
      this.profiles.findOne({ user: id }).lean(),
      this.matches.find({ participants: user._id }).sort({ createdAt: -1 }).limit(10).populate('sides.users', 'username').lean(),
      this.tournaments.find({ organizer: user._id }).select('name status startDate').limit(10).lean(),
      this.transactions.find({ user: user._id }).sort({ createdAt: -1 }).limit(10).populate('tournament', 'name').lean(),
      this.reports.find({ targetUser: user._id }).sort({ createdAt: -1 }).limit(10).populate('reporter', 'username').lean(),
      this.sessions.countDocuments({ user: user._id, revokedAt: null, expiresAt: { $gt: new Date() } }),
    ]);
    return { user, profile, matches, tournaments, payments, reportsAgainst, activeSessions: sessions };
  }

  /** Staff can only act on accounts strictly below their own rank. */
  private assertCanActOn(actor: JwtUser, target: { _id: Types.ObjectId; role: string }) {
    if (String(target._id) === actor.sub) throw new BadRequestException('You cannot change your own account status');
    if (ROLE_RANK[target.role as Role] >= ROLE_RANK[actor.role]) throw new ForbiddenException('You cannot act on an account with equal or higher privileges');
  }

  async setStatus(id: string, actor: JwtUser, dto: StatusDto) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException('User not found');
    this.assertCanActOn(actor, user);
    if (dto.status !== 'active' && !dto.reason) throw new BadRequestException('A reason is required');
    user.status = dto.status as AccountStatus;
    user.statusReason = dto.status === 'active' ? undefined : dto.reason;
    user.suspendedUntil = dto.status === 'suspended' && dto.days ? new Date(Date.now() + dto.days * 86_400_000) : undefined;
    await user.save();
    if (dto.status !== 'active') {
      await this.sessions.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    }
    await this.notifications.notify({
      user: user._id, type: NotificationType.SYSTEM,
      title: dto.status === 'active' ? 'Your account has been reinstated' : `Your account has been ${dto.status}`,
      body: dto.reason, email: true,
    });
    await this.audit.log({
      actor, action: `user.${dto.status === 'active' ? 'reinstated' : dto.status}`, targetType: 'user', targetId: user._id,
      metadata: { reason: dto.reason, days: dto.days }, severity: dto.status === 'banned' ? 'critical' : 'warning',
    });
    return { ok: true, status: user.status, suspendedUntil: user.suspendedUntil };
  }

  async revokeOrganizer(id: string, actor: JwtUser, reason: string) {
    const user = await this.users.findOneAndUpdate({ _id: id, role: Role.ORGANIZER }, { $set: { role: Role.PLAYER } }, { returnDocument: 'after' });
    if (!user) throw new NotFoundException('Organizer not found');
    await this.sessions.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    await this.notifications.notify({ user: user._id, type: NotificationType.SYSTEM, title: 'Your organizer access was revoked', body: reason, email: true });
    await this.audit.log({ actor, action: 'organizer.revoked', targetType: 'user', targetId: user._id, metadata: { reason }, severity: 'warning' });
    return { ok: true };
  }

  async organizers(q: PaginationQuery) {
    const filter: Record<string, unknown> = { role: Role.ORGANIZER };
    if (q.search) filter.username = { $regex: escapeRegex(q.search), $options: 'i' };
    const page = await paginate<any>(this.users, filter, q, { select: 'username email status createdAt lastLoginAt' });
    const stats = await this.tournaments.aggregate([
      { $match: { organizer: { $in: page.items.map((u) => u._id) } } },
      { $group: { _id: '$organizer', total: { $sum: 1 }, completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } }, participants: { $sum: '$registeredCount' } } },
    ]);
    const byId = new Map(stats.map((s) => [String(s._id), s]));
    return { ...page, items: page.items.map((u) => ({ ...u, stats: byId.get(String(u._id)) ?? { total: 0, completed: 0, participants: 0 } })) };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(private readonly service: AdminService) {}

  @RequirePermissions(AdminPermission.USERS) @Get('users') users(@Query() q: UserQuery) { return this.service.listUsers(q); }
  @RequirePermissions(AdminPermission.USERS) @Get('users/:id') user(@Param('id', ParseObjectIdPipe) id: string) { return this.service.userDetail(id); }
  @RequirePermissions(AdminPermission.USERS) @Post('users/:id/status')
  status(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: StatusDto) { return this.service.setStatus(id, u, dto); }
  @RequirePermissions(AdminPermission.ORGANIZERS) @Get('organizers') organizers(@Query() q: PaginationQuery) { return this.service.organizers(q); }
  @RequirePermissions(AdminPermission.ORGANIZERS) @Post('organizers/:id/revoke')
  revoke(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: RevokeDto) { return this.service.revokeOrganizer(id, u, dto.reason); }
}

@Module({ controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
