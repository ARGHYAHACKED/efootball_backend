import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AuditLog, type AuditLogDocument } from './schemas/audit-log.schema.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';

export interface AuditEntry {
  actor?: JwtUser | { sub: string; role?: string };
  action: string;
  targetType?: string;
  targetId?: string | Types.ObjectId;
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
  severity?: 'info' | 'warning' | 'critical';
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  constructor(@InjectModel(AuditLog.name) private readonly logs: Model<AuditLogDocument>) {}

  /** Never throws: audit failures are logged but must not break the business action. */
  async log(entry: AuditEntry): Promise<void> {
    try {
      await this.logs.create({
        actor: entry.actor ? new Types.ObjectId(entry.actor.sub) : undefined,
        actorRole: entry.actor?.role,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId ? new Types.ObjectId(String(entry.targetId)) : undefined,
        metadata: entry.metadata,
        ip: entry.ip,
        userAgent: entry.userAgent,
        severity: entry.severity ?? 'info',
      });
    } catch (err) {
      this.logger.error(`Failed to write audit log for ${entry.action}: ${(err as Error).message}`);
    }
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
