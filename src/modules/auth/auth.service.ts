import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, type AdminPermission, type AuthUser, type Role } from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Session, type SessionDocument } from './schemas/session.schema.js';
import { MailService } from '../notifications/mail.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AppConfig } from '../../config/configuration.js';
import type { ChangePasswordDto, LoginDto, RegisterDto } from './dto/auth.dto.js';
import { isReservedHostUsername } from '../hosts/host-utils.js';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  refreshExpires: Date;
  user: AuthUser;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

@Injectable()
export class AuthService {
  private readonly cfg: AppConfig;
  private googleClient?: OAuth2Client;

  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Session.name) private readonly sessions: Model<SessionDocument>,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    config: ConfigService,
  ) {
    this.cfg = config.getOrThrow<AppConfig>('app');
    if (this.cfg.google.enabled) this.googleClient = new OAuth2Client(this.cfg.google.clientId);
  }

  static hashPassword(password: string) {
    return hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  }

  async register(dto: RegisterDto, meta: RequestMeta): Promise<IssuedTokens> {
    const s = await this.settings.get();
    if (!s.registrationsEnabled) throw new ForbiddenException('New registrations are temporarily disabled');
    const email = dto.email.toLowerCase();
    const usernameLower = dto.username.toLowerCase();
    if (isReservedHostUsername(dto.username)) throw new ConflictException('Username is taken');
    const existing = await this.users.findOne({ $or: [{ email }, { usernameLower }] }).select('email').lean();
    if (existing) {
      throw new ConflictException(existing.email === email ? 'Email is already registered' : 'Username is taken');
    }
    const passwordHash = await AuthService.hashPassword(dto.password);
    let user: UserDocument;
    try {
      user = await this.users.create({ email, username: dto.username, usernameLower, passwordHash });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('Email or username already registered');
      throw err;
    }
    await this.profiles.create({ user: user._id, username: user.username, fullName: dto.fullName ?? '' });
    await this.sendVerificationEmail(user);
    await this.audit.log({ actor: { sub: String(user._id), role: user.role }, action: 'auth.register', targetType: 'user', targetId: user._id, ...meta });
    return this.issueTokens(user, meta);
  }

  async login(dto: LoginDto, meta: RequestMeta): Promise<IssuedTokens> {
    const id = dto.identifier.toLowerCase();
    const user = await this.users
      .findOne(id.includes('@') ? { email: id } : { usernameLower: id })
      .select('+passwordHash +failedLoginCount +lockedUntil');
    const invalid = new UnauthorizedException('Invalid email/username or password');
    // Platform host accounts are operated from the Super Admin console and never sign in.
    if (!user || user.isHost) throw invalid;

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new ForbiddenException('Too many failed attempts. Try again later or reset your password.');
    }
    if (!user.passwordHash) throw new UnauthorizedException('This account uses Google sign-in');

    const ok = await verify(user.passwordHash, dto.password).catch(() => false);
    if (!ok) {
      user.failedLoginCount = (user.failedLoginCount ?? 0) + 1;
      if (user.failedLoginCount >= MAX_FAILED_LOGINS) {
        user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
        user.failedLoginCount = 0;
      }
      await user.save();
      await this.audit.log({ actor: { sub: String(user._id) }, action: 'auth.login_failed', targetType: 'user', targetId: user._id, severity: 'warning', ...meta });
      throw invalid;
    }
    this.assertActive(user);
    user.failedLoginCount = 0;
    user.lockedUntil = undefined;
    user.lastLoginAt = new Date();
    await user.save();
    await this.audit.log({ actor: { sub: String(user._id), role: user.role }, action: 'auth.login', targetType: 'user', targetId: user._id, ...meta });
    return this.issueTokens(user, meta);
  }

  async googleLogin(idToken: string, meta: RequestMeta): Promise<IssuedTokens> {
    if (!this.googleClient) throw new ServiceUnavailableException('Google sign-in is not configured');
    let payload;
    try {
      const ticket = await this.googleClient.verifyIdToken({ idToken, audience: this.cfg.google.clientId });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid Google credential');
    }
    if (!payload?.email || !payload.email_verified || !payload.sub) {
      throw new UnauthorizedException('Google account email is not verified');
    }
    const email = payload.email.toLowerCase();
    let user = await this.users.findOne({ $or: [{ googleId: payload.sub }, { email }] });
    if (user?.isHost) throw new UnauthorizedException('This account cannot sign in');
    if (user) {
      if (!user.googleId) user.googleId = payload.sub;
      user.emailVerified = true;
    } else {
      const s = await this.settings.get();
      if (!s.registrationsEnabled) throw new ForbiddenException('New registrations are temporarily disabled');
      const username = await this.uniqueUsername(email.split('@')[0]);
      user = await this.users.create({
        email, username, usernameLower: username.toLowerCase(), googleId: payload.sub, emailVerified: true,
      });
      await this.profiles.create({ user: user._id, username, fullName: payload.name ?? '', avatarUrl: payload.picture });
    }
    this.assertActive(user);
    user.lastLoginAt = new Date();
    await user.save();
    await this.audit.log({ actor: { sub: String(user._id), role: user.role }, action: 'auth.google_login', targetType: 'user', targetId: user._id, ...meta });
    return this.issueTokens(user, meta);
  }

  /** Rotate a refresh token. Reuse of a revoked token revokes the entire session family. */
  async refresh(rawToken: string | undefined, meta: RequestMeta): Promise<IssuedTokens> {
    if (!rawToken) throw new UnauthorizedException('No refresh token');
    const session = await this.sessions.findOne({ tokenHash: sha256(rawToken) });
    if (!session) throw new UnauthorizedException('Invalid refresh token');
    if (session.revokedAt) {
      await this.sessions.updateMany({ family: session.family, revokedAt: null }, { $set: { revokedAt: new Date() } });
      await this.audit.log({ actor: { sub: String(session.user) }, action: 'auth.refresh_reuse_detected', severity: 'critical', metadata: { family: session.family }, ...meta });
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    if (session.expiresAt < new Date()) throw new UnauthorizedException('Session expired');
    const user = await this.users.findById(session.user);
    if (!user) throw new UnauthorizedException('Account not found');
    this.assertActive(user);

    // Atomically revoke so two concurrent refreshes cannot both succeed.
    const revoked = await this.sessions.findOneAndUpdate(
      { _id: session._id, revokedAt: null },
      { $set: { revokedAt: new Date(), lastUsedAt: new Date() } },
    );
    if (!revoked) throw new UnauthorizedException('Refresh token already used');
    const tokens = await this.issueTokens(user, meta, session.family);
    await this.sessions.updateOne({ _id: session._id }, { $set: { replacedBy: sha256(tokens.refreshToken) } });
    return tokens;
  }

  async logout(rawToken: string | undefined) {
    if (rawToken) await this.sessions.updateOne({ tokenHash: sha256(rawToken) }, { $set: { revokedAt: new Date() } });
    return { ok: true };
  }

  async logoutAll(userId: string) {
    await this.sessions.updateMany({ user: userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    return { ok: true };
  }

  async listSessions(userId: string, currentRaw?: string) {
    const current = currentRaw ? sha256(currentRaw) : undefined;
    const rows = await this.sessions
      .find({ user: userId, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .lean();
    return rows.map((s) => ({
      id: String(s._id), userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt ?? s.createdAt,
      current: s.tokenHash === current,
    }));
  }

  async revokeSession(userId: string, sessionId: string) {
    const res = await this.sessions.updateOne({ _id: sessionId, user: userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    if (!res.matchedCount) throw new NotFoundException('Session not found');
    return { ok: true };
  }

  async me(userId: string): Promise<AuthUser> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    return this.toAuthUser(user);
  }

  async verifyEmail(token: string) {
    const user = await this.users.findOne({ emailVerifyTokenHash: sha256(token), emailVerifyExpires: { $gt: new Date() } });
    if (!user) throw new BadRequestException('Verification link is invalid or has expired');
    user.emailVerified = true;
    user.emailVerifyTokenHash = undefined;
    user.emailVerifyExpires = undefined;
    await user.save();
    return { ok: true };
  }

  async resendVerification(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();
    if (user.emailVerified) return { ok: true, alreadyVerified: true };
    await this.sendVerificationEmail(user);
    return { ok: true };
  }

  /** Always responds OK so the endpoint cannot be used to discover registered emails. */
  async forgotPassword(email: string, meta: RequestMeta) {
    const user = await this.users.findOne({ email: email.toLowerCase() });
    if (user && !user.isHost && user.status !== AccountStatus.BANNED) {
      const token = randomBytes(32).toString('base64url');
      user.passwordResetTokenHash = sha256(token);
      user.passwordResetExpires = new Date(Date.now() + 60 * 60_000);
      await user.save();
      const link = `${this.cfg.frontendUrl}/reset-password?token=${token}`;
      await this.mail.send(user.email, 'Reset your KickOff Arena password',
        `We received a request to reset your password. This link is valid for 1 hour:\n${link}\n\nIf you did not request this, ignore this email.`);
      await this.audit.log({ actor: { sub: String(user._id) }, action: 'auth.password_reset_requested', targetType: 'user', targetId: user._id, ...meta });
    }
    return { ok: true };
  }

  async resetPassword(token: string, password: string, meta: RequestMeta) {
    const user = await this.users
      .findOne({ passwordResetTokenHash: sha256(token), passwordResetExpires: { $gt: new Date() } })
      .select('+passwordResetTokenHash');
    if (!user) throw new BadRequestException('Reset link is invalid or has expired');
    user.passwordHash = await AuthService.hashPassword(password);
    user.passwordResetTokenHash = undefined;
    user.passwordResetExpires = undefined;
    user.lockedUntil = undefined;
    user.failedLoginCount = 0;
    await user.save();
    await this.logoutAll(String(user._id));
    await this.audit.log({ actor: { sub: String(user._id) }, action: 'auth.password_reset', targetType: 'user', targetId: user._id, severity: 'warning', ...meta });
    return { ok: true };
  }

  async changePassword(userId: string, dto: ChangePasswordDto, meta: RequestMeta) {
    const user = await this.users.findById(userId).select('+passwordHash');
    if (!user) throw new NotFoundException();
    if (user.passwordHash) {
      if (!dto.currentPassword) throw new BadRequestException('Current password is required');
      const ok = await verify(user.passwordHash, dto.currentPassword).catch(() => false);
      if (!ok) throw new BadRequestException('Current password is incorrect');
    }
    user.passwordHash = await AuthService.hashPassword(dto.newPassword);
    await user.save();
    await this.audit.log({ actor: { sub: userId }, action: 'auth.password_changed', targetType: 'user', targetId: userId, ...meta });
    return { ok: true };
  }

  // ---------- helpers ----------

  private assertActive(user: UserDocument) {
    if (user.status === AccountStatus.SUSPENDED && user.suspendedUntil && user.suspendedUntil < new Date()) {
      user.status = AccountStatus.ACTIVE;
      user.suspendedUntil = undefined;
      return;
    }
    if (user.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException(`Your account is ${user.status}${user.statusReason ? `: ${user.statusReason}` : ''}`);
    }
  }

  private async sendVerificationEmail(user: UserDocument) {
    const token = randomBytes(32).toString('base64url');
    await this.users.updateOne(
      { _id: user._id },
      { $set: { emailVerifyTokenHash: sha256(token), emailVerifyExpires: new Date(Date.now() + 24 * 3600_000) } },
    );
    const link = `${this.cfg.frontendUrl}/verify-email?token=${token}`;
    await this.mail.send(user.email, 'Verify your KickOff Arena email',
      `Welcome to KickOff Arena, ${user.username}!\nConfirm your email address (valid for 24 hours):\n${link}`);
  }

  private async uniqueUsername(base: string) {
    const clean = base.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 14) || 'player';
    let candidate = clean.length >= 3 ? clean : `${clean}_fc`;
    for (let i = 0; i < 20; i++) {
      if (!isReservedHostUsername(candidate) && !(await this.users.exists({ usernameLower: candidate.toLowerCase() }))) return candidate;
      candidate = `${clean.slice(0, 14)}_${Math.floor(Math.random() * 9000 + 1000)}`;
    }
    return `player_${randomUUID().slice(0, 8)}`;
  }

  async toAuthUser(user: UserDocument | (User & { _id: Types.ObjectId })): Promise<AuthUser> {
    const profile = await this.profiles.findOne({ user: user._id }).select('avatarUrl profileCompleted').lean();
    return {
      id: String(user._id),
      email: user.email,
      username: user.username,
      role: user.role as Role,
      permissions: (user.permissions ?? []) as AdminPermission[],
      emailVerified: user.emailVerified,
      status: user.status as AccountStatus,
      avatarUrl: profile?.avatarUrl,
      profileCompleted: profile?.profileCompleted ?? false,
    };
  }

  private async issueTokens(user: UserDocument, meta: RequestMeta, family?: string): Promise<IssuedTokens> {
    const accessToken = await this.jwt.signAsync({
      sub: String(user._id), role: user.role, permissions: user.permissions, username: user.username,
    });
    const refreshToken = randomBytes(48).toString('base64url');
    const refreshExpires = new Date(Date.now() + this.cfg.jwt.refreshTtlDays * 86_400_000);
    await this.sessions.create({
      user: user._id,
      family: family ?? randomUUID(),
      tokenHash: sha256(refreshToken),
      expiresAt: refreshExpires,
      userAgent: meta.userAgent?.slice(0, 300),
      ip: meta.ip,
      lastUsedAt: new Date(),
    });
    return { accessToken, refreshToken, refreshExpires, user: await this.toAuthUser(user) };
  }
}
