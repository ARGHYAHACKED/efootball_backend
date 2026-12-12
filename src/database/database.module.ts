import { Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../config/configuration.js';

const logger = new Logger('Database');
/** The local replica set (dev/test only), stopped and cleaned up on shutdown. */
let localReplSet: { stop: (o?: any) => Promise<boolean> } | undefined;

/**
 * Connects to MongoDB Atlas when MONGODB_URI is set.
 * In development/test with no URI, starts a single-node in-memory replica set
 * (replica set so multi-document transactions work), persisted to
 * `.mongodb-data/` in development so data survives restarts.
 */
async function resolveUri(cfg: AppConfig): Promise<string> {
  if (cfg.mongodbUri) return cfg.mongodbUri;
  if (cfg.isProduction) throw new Error('MONGODB_URI is required in production');

  const { MongoMemoryReplSet } = await import('mongodb-memory-server');
  const persist = cfg.nodeEnv === 'development';
  if (persist) {
    const { mkdirSync } = await import('node:fs');
    mkdirSync('.mongodb-data', { recursive: true });
  }
  // Ephemeral (test) data lives under the project, not the OS temp dir, and is removed on shutdown.
  let tmpDir: string | undefined;
  if (!persist) {
    const { mkdtempSync, mkdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    mkdirSync('.tmp', { recursive: true });
    tmpDir = mkdtempSync(join('.tmp', 'mongo-'));
  }
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    // A fixed port keeps the persisted replica-set config valid across restarts.
    instanceOpts: [{ dbPath: persist ? '.mongodb-data' : tmpDir, storageEngine: 'wiredTiger', port: persist ? Number(process.env.DEV_MONGO_PORT ?? 27117) : undefined }],
  });
  localReplSet = replSet;
  const uri = replSet.getUri('kickoff');
  logger.warn(`MONGODB_URI not set: using local in-memory replica set (${persist ? 'persisted to .mongodb-data' : 'ephemeral'})`);
  return uri;
}

@Module({
  imports: [
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const cfg = config.getOrThrow<AppConfig>('app');
        const uri = await resolveUri(cfg);
        return {
          uri,
          autoIndex: true,
          serverSelectionTimeoutMS: 15000,
          connectionFactory: (connection: any) => {
            connection.on('connected', () => logger.log('MongoDB connected'));
            connection.on('error', (err: Error) => logger.error(`MongoDB error: ${err.message}`));
            return connection;
          },
        };
      },
    }),
  ],
})
export class DatabaseModule implements OnApplicationShutdown {
  async onApplicationShutdown() {
    if (!localReplSet) return;
    const persist = process.env.NODE_ENV === 'development' || !process.env.NODE_ENV;
    await localReplSet.stop({ doCleanup: !persist, force: !persist });
    localReplSet = undefined;
  }
}
