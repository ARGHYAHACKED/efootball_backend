import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { verify } from '@node-rs/argon2';
import type { Model } from 'mongoose';
import { ADMIN_PERMISSIONS, AccountStatus, Role, USERNAME_REGEX } from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Session, type SessionDocument } from '../auth/schemas/session.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { AuditLog, type AuditLogDocument } from '../audit/schemas/audit-log.schema.js';
import { AuthService } from '../auth/auth.service.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class SuperAdminConfigError extends Error {}

export interface SuperAdminCredentials {
  email: string;
  username: string;
  password: string;
}

/** Reads SUPER_ADMIN_* from the environment. Returns null when none are set; throws when they are set but invalid. */
export function readSuperAdminEnv(env: NodeJS.ProcessEnv = process.env): SuperAdminCredentials | null {
  const email = env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  const username = env.SUPER_ADMIN_USERNAME?.trim() ?? '';
  const password = env.SUPER_ADMIN_PASSWORD ?? '';
  if (!email && !username && !password) return null;
  const missing = [!email && 'SUPER_ADMIN_EMAIL', !username && 'SUPER_ADMIN_USERNAME', !password && 'SUPER_ADMIN_PASSWORD'].filter(Boolean);
  if (missing.length) throw new SuperAdminConfigError(`Missing ${missing.join(', ')}.`);
  if (!EMAIL_RE.test(email)) throw new SuperAdminConfigError('SUPER_ADMIN_EMAIL is not a valid email address.');
  if (!USERNAME_REGEX.test(username)) throw new SuperAdminConfigError('SUPER_ADMIN_USERNAME must be 3-20 letters, numbers or underscores.');
  if (password.length < 12 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new SuperAdminConfigError('SUPER_ADMIN_PASSWORD must be 12-72 characters and include letters and numbers.');
  }
  if (/^(password|admin|superadmin|kickoff|qwerty|12345)/i.test(password)) {
    throw new SuperAdminConfigError('SUPER_ADMIN_PASSWORD is too easy to guess (it starts with a common word). Choose a long, unique password.');
  }
  return { email, username, password };
}

export interface SyncResult {
  action: 'created' | 'updated' | 'unchanged';
  username: string;
  removed: string[];
}

/**
 * Keeps exactly one super admin: the account described by SUPER_ADMIN_* in the environment.
 * Sign-up can never create staff, so the environment is the only way to become super admin.
 */
@Injectable()
export class SuperAdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger('SuperAdmin');

  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Session.name) private readonly sessions: Model<SessionDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(AuditLog.name) private readonly logs: Model<AuditLogDocument>,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || process.env.SUPER_ADMIN_SKIP_STARTUP_SYNC === 'true') return;
    try {
      const creds = readSuperAdminEnv();
      if (!creds) return;
      const r = await this.sync(creds);
      if (r.action !== 'unchanged' || r.removed.length) {
        this.logger.log(`Super admin "${r.username}" ${r.action}${r.removed.length ? `; removed: ${r.removed.join(', ')}` : ''}`);
      }
    } catch (err) {
      // Never stop the platform from starting because of this; the error explains what to fix.
      this.logger.error(`Super admin not applied: ${(err as Error).message}`);
    }
  }

  async sync(creds: SuperAdminCredentials): Promise<SyncResult> {
    const usernameLower = creds.username.toLowerCase();
    const byEmail = await this.users.findOne({ email: creds.email }).select('+passwordHash');
    const byName = await this.users.findOne({ usernameLower }).select('+passwordHash');
    if (byEmail && byName && !byEmail._id.equals(byName._id)) {
      throw new SuperAdminConfigError('SUPER_ADMIN_EMAIL and SUPER_ADMIN_USERNAME belong to two different existing accounts.');
    }
    let user = byEmail ?? byName;
    if (user && user.role !== Role.SUPER_ADMIN) {
      throw new SuperAdminConfigError(
        `The ${byEmail ? 'email' : 'username'} is already used by a ${user.role} account. Use an email and username that are not registered on the site.`,
      );
    }

    let action: SyncResult['action'] = 'unchanged';
    if (!user) {
      user = await this.users.create({
        email: creds.email,
        username: creds.username,
        usernameLower,
        passwordHash: await AuthService.hashPassword(creds.password),
        role: Role.SUPER_ADMIN,
        permissions: ADMIN_PERMISSIONS,
        status: AccountStatus.ACTIVE,
        emailVerified: true,
      });
      await this.profiles.create({ user: user._id, username: user.username });
      action = 'created';
    } else {
      const passwordChanged = !(await verify(user.passwordHash ?? '', creds.password).catch(() => false));
      const identityChanged = user.email !== creds.email || user.username !== creds.username;
      if (passwordChanged || identityChanged || user.status !== AccountStatus.ACTIVE) {
        user.email = creds.email;
        user.username = creds.username;
        user.usernameLower = usernameLower;
        if (passwordChanged) user.passwordHash = await AuthService.hashPassword(creds.password);
        user.status = AccountStatus.ACTIVE;
        user.failedLoginCount = 0;
        user.lockedUntil = undefined;
        user.permissions = ADMIN_PERMISSIONS;
        await user.save();
        if (passwordChanged) await this.sessions.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
        action = 'updated';
      }
    }

    // Only one super admin: remove any other.
    const others = await this.users.find({ role: Role.SUPER_ADMIN, _id: { $ne: user._id } }).select('username');
    for (const o of others) {
      await this.sessions.deleteMany({ user: o._id });
      await this.profiles.deleteOne({ user: o._id });
      await this.users.deleteOne({ _id: o._id });
    }
    const removed = others.map((o) => o.username);

    if (action !== 'unchanged' || removed.length) {
      await this.logs.create({
        actor: user._id, actorRole: Role.SUPER_ADMIN, action: `admin.super_admin_${action === 'unchanged' ? 'synced' : action}`,
        targetType: 'user', targetId: user._id, severity: 'critical', metadata: { via: 'SUPER_ADMIN_* environment', removed },
      });
    }
    return { action, username: user.username, removed };
  }
}
