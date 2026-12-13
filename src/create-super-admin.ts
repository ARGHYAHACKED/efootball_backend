/**
 * Creates the platform's super admin account directly from environment variables.
 * There is no way to become super admin through the website: sign-up always creates
 * a player, and this script must be run by someone with access to the server's
 * environment and database.
 *
 *   SUPER_ADMIN_EMAIL=owner@example.com
 *   SUPER_ADMIN_USERNAME=kickoff_owner
 *   SUPER_ADMIN_PASSWORD=a-long-unique-password
 *
 *   npm run create-super-admin                      create the account (only if no super admin exists)
 *   npm run create-super-admin -- --reset-password  set a new password for that same account
 *
 * Remove SUPER_ADMIN_PASSWORD from the environment after running it.
 */
import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { ADMIN_PERMISSIONS, AccountStatus, Role, USERNAME_REGEX } from '@kickoff/shared';
import { AppModule } from './app.module.js';
import { AuthService } from './modules/auth/auth.service.js';

// Load .env before reading the SUPER_ADMIN_* values (real environment variables take precedence).
if (existsSync('.env')) process.loadEnvFile('.env');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(msg: string): never {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

function readConfig() {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const username = process.env.SUPER_ADMIN_USERNAME?.trim();
  const password = process.env.SUPER_ADMIN_PASSWORD ?? '';
  const missing = [!email && 'SUPER_ADMIN_EMAIL', !username && 'SUPER_ADMIN_USERNAME', !password && 'SUPER_ADMIN_PASSWORD'].filter(Boolean);
  if (missing.length) fail(`Missing ${missing.join(', ')} in the environment (.env).`);
  if (!EMAIL_RE.test(email!)) fail('SUPER_ADMIN_EMAIL is not a valid email address.');
  if (!USERNAME_REGEX.test(username!)) fail('SUPER_ADMIN_USERNAME must be 3-20 letters, numbers or underscores.');
  if (password.length < 12 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    fail('SUPER_ADMIN_PASSWORD must be 12-72 characters and include letters and numbers.');
  }
  if (/^(password|admin|superadmin|kickoff)/i.test(password)) fail('SUPER_ADMIN_PASSWORD is too easy to guess. Choose a long, unique password.');
  return { email: email!, username: username!, password };
}

async function main() {
  const { email, username, password } = readConfig();
  const resetPassword = process.argv.includes('--reset-password');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const users = app.get<Model<any>>(getModelToken('User'));
    const profiles = app.get<Model<any>>(getModelToken('PlayerProfile'));
    const sessions = app.get<Model<any>>(getModelToken('Session'));
    const audit = app.get<Model<any>>(getModelToken('AuditLog'));

    const existingSuper = await users.findOne({ role: Role.SUPER_ADMIN });

    if (existingSuper) {
      const same = existingSuper.email === email && existingSuper.usernameLower === username.toLowerCase();
      if (!same) fail(`A super admin already exists ("${existingSuper.username}"). Only one can be created with this script.`);
      if (!resetPassword) {
        console.log(`\n✓ "${existingSuper.username}" is already the super admin. Nothing to do.`);
        console.log('  To set a new password, run: npm run create-super-admin -- --reset-password\n');
        return;
      }
      existingSuper.passwordHash = await AuthService.hashPassword(password);
      existingSuper.status = AccountStatus.ACTIVE;
      existingSuper.failedLoginCount = 0;
      existingSuper.lockedUntil = undefined;
      await existingSuper.save();
      await sessions.updateMany({ user: existingSuper._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
      await audit.create({
        actor: existingSuper._id, actorRole: Role.SUPER_ADMIN, action: 'admin.super_admin_password_reset',
        targetType: 'user', targetId: existingSuper._id, severity: 'critical', metadata: { via: 'create-super-admin script' },
      });
      console.log(`\n✓ Password updated for super admin "${existingSuper.username}". All their sessions were signed out.\n`);
      return;
    }

    const clash = await users.findOne({ $or: [{ email }, { usernameLower: username.toLowerCase() }] });
    if (clash) fail(`The ${clash.email === email ? 'email' : 'username'} is already used by another account. Choose a different SUPER_ADMIN_EMAIL / SUPER_ADMIN_USERNAME.`);

    const user = await users.create({
      email,
      username,
      usernameLower: username.toLowerCase(),
      passwordHash: await AuthService.hashPassword(password),
      role: Role.SUPER_ADMIN,
      permissions: ADMIN_PERMISSIONS,
      status: AccountStatus.ACTIVE,
      emailVerified: true,
    });
    await profiles.create({ user: user._id, username: user.username });
    await audit.create({
      actor: user._id, actorRole: Role.SUPER_ADMIN, action: 'admin.super_admin_created',
      targetType: 'user', targetId: user._id, severity: 'critical', metadata: { via: 'create-super-admin script' },
    });
    console.log(`\n✓ Super admin "${user.username}" created. Sign in at the Super Admin console with this email or username.`);
    console.log('  Now remove SUPER_ADMIN_PASSWORD from your .env file.\n');
  } finally {
    await app.close();
  }
}

await main();
