/**
 * One-time production bootstrap: promotes an existing, registered account to super admin.
 * Works only while the database has no super admin, so it cannot be used to take over a
 * running platform. Register the account on the website first, then run:
 *
 *   node dist/create-super-admin.js <username>
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { ADMIN_PERMISSIONS, AccountStatus, Role } from '@kickoff/shared';
import { AppModule } from './app.module.js';

async function main() {
  const username = process.argv[2]?.trim();
  if (!username) {
    console.error('Usage: node dist/create-super-admin.js <username>');
    process.exit(1);
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const users = app.get<Model<any>>(getModelToken('User'));
    const audit = app.get<Model<any>>(getModelToken('AuditLog'));
    if (await users.exists({ role: Role.SUPER_ADMIN })) {
      console.error('A super admin already exists. Manage admins from the Super Admin dashboard instead.');
      process.exitCode = 1;
      return;
    }
    const user = await users.findOne({ usernameLower: username.toLowerCase() });
    if (!user) {
      console.error(`No account named "${username}". Register it on the website first.`);
      process.exitCode = 1;
      return;
    }
    if (user.status !== AccountStatus.ACTIVE) {
      console.error(`Account "${username}" is ${user.status}.`);
      process.exitCode = 1;
      return;
    }
    user.role = Role.SUPER_ADMIN;
    user.permissions = ADMIN_PERMISSIONS;
    await user.save();
    await audit.create({
      actor: user._id, actorRole: Role.SUPER_ADMIN, action: 'admin.super_admin_bootstrapped',
      targetType: 'user', targetId: user._id, severity: 'critical', metadata: { via: 'create-super-admin script' },
    });
    console.log(`"${user.username}" is now the super admin. Sign out and back in to load the new role.`);
  } finally {
    await app.close();
  }
}

await main();
