/**
 * Creates the platform host accounts HOST-001 … HOST-048 if any are missing.
 * Safe to run any number of times: existing accounts are never duplicated or changed.
 * The backend also does this automatically on every start, and super admins can run it
 * from Super Admin → Bot Users. This script is for running it by hand.
 *
 *   npm run init-hosts
 */
import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { HostsService } from './modules/hosts/hosts.service.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const r = await app.get(HostsService).ensureAccounts();
  console.log(`\n✓ Host accounts: ${r.total} in total (${r.created} created now, ${r.existing} already existed).\n`);
} finally {
  await app.close();
}
