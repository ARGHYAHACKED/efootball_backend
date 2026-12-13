import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ROLE_RANK, Role } from '@kickoff/shared';
import type { JwtUser } from '../decorators/auth.decorators.js';
import { SettingsService } from '../../modules/settings/settings.service.js';

/** Paths that must keep working during maintenance: sign-in for staff and provider webhooks. */
const ALWAYS_ALLOWED = [/\/auth\//, /\/payments\/webhook$/, /\/traffic\/collect$/];

/**
 * Runs after AuthGuard. While maintenance mode is on, non-staff users can still
 * read (GET) but every write is rejected with 503. Staff (admin+) are unaffected.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly settings: SettingsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<{ method: string; path: string; user?: JwtUser }>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    if (ALWAYS_ALLOWED.some((r) => r.test(req.path))) return true;
    const s = await this.settings.get();
    if (!s.maintenanceMode) return true;
    if (req.user && ROLE_RANK[req.user.role] >= ROLE_RANK[Role.ADMIN]) return true;
    throw new ServiceUnavailableException(s.maintenanceMessage || 'The platform is under maintenance. Please try again shortly.');
  }
}
