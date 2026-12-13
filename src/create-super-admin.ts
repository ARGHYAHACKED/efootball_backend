/**
 * Applies the super admin from SUPER_ADMIN_EMAIL / SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD.
 * The backend also does this automatically on every start, so on Render you only need to set
 * the three variables. This script is for running it by hand (for example against Atlas from
 * your own computer).
 *
 * There is always exactly one super admin: the account in the environment. Any other super
 * admin account is removed. Sign-up can never create staff accounts.
 *
 *   npm run create-super-admin
 */
import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { readSuperAdminEnv, SuperAdminBootstrapService, SuperAdminConfigError } from './modules/super-admin/super-admin-bootstrap.service.js';

// Load .env (real environment variables take precedence).
if (existsSync('.env')) process.loadEnvFile('.env');
// This run reports the result itself; skip the automatic startup copy.
process.env.SUPER_ADMIN_SKIP_STARTUP_SYNC = 'true';

function fail(msg: string): never {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

async function main() {
  let creds;
  try {
    creds = readSuperAdminEnv();
  } catch (err) {
    fail((err as Error).message);
  }
  if (!creds) fail('Set SUPER_ADMIN_EMAIL, SUPER_ADMIN_USERNAME and SUPER_ADMIN_PASSWORD in the environment (.env).');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const r = await app.get(SuperAdminBootstrapService).sync(creds);
    const verb = { created: 'created', updated: 'updated (password or details changed; old sessions signed out)', unchanged: 'already up to date' }[r.action];
    console.log(`\n✓ Super admin "${r.username}" ${verb}.`);
    if (r.removed.length) console.log(`  Removed other super admin accounts: ${r.removed.join(', ')}`);
    console.log('  Sign in at the Super Admin console with this email or username.\n');
  } catch (err) {
    if (err instanceof SuperAdminConfigError) fail(err.message);
    throw err;
  } finally {
    await app.close();
  }
}

await main();
