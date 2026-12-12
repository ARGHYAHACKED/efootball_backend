import { Controller, Get } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiTags } from '@nestjs/swagger';
import type { Connection } from 'mongoose';
import { Public } from './common/decorators/auth.decorators.js';

@ApiTags('health')
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  @Public()
  @Get()
  async health() {
    let db = 'down';
    let latencyMs: number | null = null;
    try {
      const t = Date.now();
      await this.connection.db?.admin().ping();
      latencyMs = Date.now() - t;
      db = 'up';
    } catch {
      db = 'down';
    }
    return { status: db === 'up' ? 'ok' : 'degraded', database: db, dbLatencyMs: latencyMs, uptimeSec: Math.round(process.uptime()) };
  }
}
