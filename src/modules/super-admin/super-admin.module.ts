import {
  BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayUnique, IsArray, IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';
import { ADMIN_PERMISSIONS, AccountStatus, NotificationType, Role, USERNAME_REGEX } from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Session, type SessionDocument } from '../auth/schemas/session.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { AuditLog, type AuditLogDocument } from '../audit/schemas/audit-log.schema.js';
import { AuthService } from '../auth/auth.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeGateway } from '../notifications/realtime.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { CurrentUser, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { escapeRegex, paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { SuperAdminBootstrapService } from './super-admin-bootstrap.service.js';

class CreateAdminDto {
  @IsOptional() @Matches(USERNAME_REGEX) existingUsername?: string;
  @IsOptional() @Transform(({ value }) => value?.trim().toLowerCase()) @IsEmail() email?: string;
  @IsOptional() @Matches(USERNAME_REGEX) username?: string;
  @IsOptional() @Matches(/^(?=.*[A-Za-z])(?=.*\d).{10,72}$/, { message: 'Admin passwords need 10+ characters with letters and numbers' }) password?: string;
  @IsArray() @ArrayUnique() @IsIn(ADMIN_PERMISSIONS, { each: true }) permissions: string[];
}
class PermissionsDto {
  @IsArray() @ArrayUnique() @IsIn(ADMIN_PERMISSIONS, { each: true }) permissions: string[];
}
class DemoteDto {
  @IsString() @MinLength(3) @MaxLength(300) reason: string;
}
class AuditQuery extends PaginationQuery {
  @IsOptional() @IsString() @MaxLength(60) action?: string;
  @IsOptional() @IsIn(['info', 'warning', 'critical']) severity?: string;
  @IsOptional() @IsString() @MaxLength(30) actor?: string;
  @IsOptional() @IsString() @MaxLength(30) targetType?: string;
}

@Injectable()
export class SuperAdminService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Session.name) private readonly sessions: Model<SessionDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(AuditLog.name) private readonly logs: Model<AuditLogDocument>,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: SettingsService,
  ) {}

  admins() {
    return this.users.find({ role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }).select('username email role permissions status lastLoginAt createdAt').sort({ role: -1, createdAt: 1 }).lean();
  }

  /** Promote an existing account, or create a new admin account. */
  async createAdmin(actor: JwtUser, dto: CreateAdminDto) {
    let user: UserDocument | null;
    if (dto.existingUsername) {
      user = await this.users.findOne({ usernameLower: dto.existingUsername.toLowerCase() });
      if (!user) throw new NotFoundException('User not found');
      if (user.isHost) throw new BadRequestException('Platform host accounts can never become staff');
      if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) throw new ConflictException('User is already an admin');
      if (user.status !== AccountStatus.ACTIVE) throw new BadRequestException('Account is not active');
      user.role = Role.ADMIN;
      user.permissions = dto.permissions;
      await user.save();
    } else {
      if (!dto.email || !dto.username || !dto.password) throw new BadRequestException('email, username and password are required for a new admin');
      const exists = await this.users.exists({ $or: [{ email: dto.email }, { usernameLower: dto.username.toLowerCase() }] });
      if (exists) throw new ConflictException('Email or username already in use');
      user = await this.users.create({
        email: dto.email, username: dto.username, usernameLower: dto.username.toLowerCase(),
        passwordHash: await AuthService.hashPassword(dto.password), role: Role.ADMIN, permissions: dto.permissions, emailVerified: true,
      });
      await this.profiles.create({ user: user._id, username: user.username });
    }
    await this.sessions.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    await this.notifications.notify({ user: user._id, type: NotificationType.SYSTEM, title: 'You have been granted admin access', link: '/admin/dashboard' });
    await this.audit.log({ actor, action: 'admin.created', targetType: 'user', targetId: user._id, metadata: { permissions: dto.permissions, promoted: Boolean(dto.existingUsername) }, severity: 'critical' });
    return { id: String(user._id), username: user.username, role: user.role, permissions: user.permissions };
  }

  async setPermissions(id: string, actor: JwtUser, permissions: string[]) {
    const user = await this.users.findOne({ _id: id, role: Role.ADMIN });
    if (!user) throw new NotFoundException('Admin not found');
    const before = user.permissions;
    user.permissions = permissions;
    await user.save();
    await this.audit.log({ actor, action: 'admin.permissions_changed', targetType: 'user', targetId: user._id, metadata: { before, after: permissions }, severity: 'critical' });
    return { id, permissions };
  }

  async demote(id: string, actor: JwtUser, reason: string) {
    if (id === actor.sub) throw new BadRequestException('You cannot demote yourself');
    const user = await this.users.findOneAndUpdate({ _id: id, role: Role.ADMIN }, { $set: { role: Role.PLAYER, permissions: [] } }, { returnDocument: 'after' });
    if (!user) throw new NotFoundException('Admin not found');
    await this.sessions.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    await this.audit.log({ actor, action: 'admin.demoted', targetType: 'user', targetId: user._id, metadata: { reason }, severity: 'critical' });
    return { ok: true };
  }

  async auditLogs(q: AuditQuery) {
    const filter: Record<string, unknown> = {};
    if (q.action) filter.action = { $regex: `^${escapeRegex(q.action)}` };
    if (q.severity) filter.severity = q.severity;
    if (q.targetType) filter.targetType = q.targetType;
    if (q.actor) {
      const u = await this.users.findOne({ usernameLower: q.actor.toLowerCase() }).select('_id').lean();
      filter.actor = u?._id ?? new Types.ObjectId();
    }
    return paginate(this.logs, filter, q, { populate: { path: 'actor', select: 'username role' } });
  }

  async security() {
    const since = new Date(Date.now() - 24 * 3600_000);
    const [failedLogins, topFailedIps, lockedAccounts, critical, reuse, activeSessions, restricted] = await Promise.all([
      this.logs.countDocuments({ action: 'auth.login_failed', createdAt: { $gte: since } }),
      this.logs.aggregate([
        { $match: { action: 'auth.login_failed', createdAt: { $gte: since } } },
        { $group: { _id: '$ip', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 5 },
      ]),
      this.users.countDocuments({ lockedUntil: { $gt: new Date() } }),
      this.logs.find({ severity: 'critical' }).sort({ createdAt: -1 }).limit(15).populate('actor', 'username').lean(),
      this.logs.countDocuments({ action: 'auth.refresh_reuse_detected', createdAt: { $gte: since } }),
      this.sessions.countDocuments({ revokedAt: null, expiresAt: { $gt: new Date() } }),
      this.users.countDocuments({ status: { $ne: AccountStatus.ACTIVE } }),
    ]);
    return {
      last24h: { failedLogins, tokenReuseDetections: reuse },
      topFailedIps: topFailedIps.map((r) => ({ ip: r._id ?? 'unknown', count: r.n })),
      lockedAccounts, activeSessions, restrictedAccounts: restricted, criticalEvents: critical,
    };
  }

  async health() {
    let db: { status: string; latencyMs: number | null; collections?: number; dataSizeMb?: number } = { status: 'down', latencyMs: null };
    try {
      const t = Date.now();
      await this.connection.db!.admin().ping();
      const stats = await this.connection.db!.stats();
      db = { status: 'up', latencyMs: Date.now() - t, collections: stats.collections, dataSizeMb: Math.round((stats.dataSize / 1048576) * 10) / 10 };
    } catch {
      /* reported as down */
    }
    const mem = process.memoryUsage();
    return {
      status: db.status === 'up' ? 'operational' : 'degraded',
      checkedAt: new Date(),
      uptimeSec: Math.round(process.uptime()),
      node: process.version,
      memory: { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 1048576), heapTotalMb: Math.round(mem.heapTotal / 1048576) },
      database: db,
      realtime: { connections: await this.realtime.connectionCount() },
      integrations: this.settings.integrations(),
    };
  }
}

@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller({ path: 'super-admin', version: '1' })
export class SuperAdminController {
  constructor(private readonly service: SuperAdminService) {}

  @Get('admins') admins() { return this.service.admins(); }
  @Get('permissions') permissions() { return { permissions: ADMIN_PERMISSIONS }; }
  @Post('admins') create(@CurrentUser() u: JwtUser, @Body() dto: CreateAdminDto) { return this.service.createAdmin(u, dto); }
  @Patch('admins/:id/permissions')
  setPermissions(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: PermissionsDto) { return this.service.setPermissions(id, u, dto.permissions); }
  @Post('admins/:id/demote')
  demote(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: DemoteDto) { return this.service.demote(id, u, dto.reason); }
  @Get('audit-logs') logs(@Query() q: AuditQuery) { return this.service.auditLogs(q); }
  @Get('security') security() { return this.service.security(); }
  @Get('health') health() { return this.service.health(); }
}

@Module({ controllers: [SuperAdminController], providers: [SuperAdminService, SuperAdminBootstrapService], exports: [SuperAdminBootstrapService] })
export class SuperAdminModule {}
