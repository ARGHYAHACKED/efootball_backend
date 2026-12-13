import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, ROLE_RANK, Role, type AdminPermission } from '@kickoff/shared';
import {
  IS_PUBLIC_KEY,
  OPTIONAL_AUTH_KEY,
  PERMISSIONS_KEY,
  PLAYER_ACCOUNT_KEY,
  ROLES_KEY,
  type JwtUser,
} from '../decorators/auth.decorators.js';
import { User, type UserDocument } from '../../modules/users/schemas/user.schema.js';

/**
 * Global guard: authenticates the bearer token, re-checks account status
 * against the database (so suspensions/role changes apply immediately),
 * then enforces @Roles and @RequirePermissions.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets);
    const optional = this.reflector.getAllAndOverride<boolean>(OPTIONAL_AUTH_KEY, targets);
    const req = ctx.switchToHttp().getRequest();
    const token = this.extractToken(req);

    if (!token) {
      if (isPublic || optional) return true;
      throw new UnauthorizedException('Authentication required');
    }

    let payload: JwtUser;
    try {
      payload = await this.jwt.verifyAsync<JwtUser>(token);
    } catch {
      if (isPublic || optional) return true;
      throw new UnauthorizedException('Invalid or expired token');
    }

    const user = await this.users
      .findById(payload.sub)
      .select('role permissions status username')
      .lean();
    if (!user) throw new UnauthorizedException('Account no longer exists');
    if (user.status !== AccountStatus.ACTIVE) {
      if (isPublic || optional) return true;
      throw new ForbiddenException(`Account is ${user.status}`);
    }

    const jwtUser: JwtUser = {
      sub: String(user._id),
      role: user.role as Role,
      permissions: (user.permissions ?? []) as AdminPermission[],
      username: user.username,
    };
    req.user = jwtUser;

    if (isPublic) return true;

    if (this.reflector.getAllAndOverride<boolean>(PLAYER_ACCOUNT_KEY, targets) && ROLE_RANK[jwtUser.role] >= ROLE_RANK[Role.ADMIN]) {
      throw new ForbiddenException('Staff accounts cannot play matches or join tournaments. Use a separate player account.');
    }

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (roles?.length) {
      const rank = ROLE_RANK[jwtUser.role];
      const allowed = roles.some((r) => rank >= ROLE_RANK[r]);
      if (!allowed) throw new ForbiddenException('Insufficient role');
    }

    const perms = this.reflector.getAllAndOverride<AdminPermission[]>(PERMISSIONS_KEY, targets);
    if (perms?.length && jwtUser.role !== Role.SUPER_ADMIN) {
      const missing = perms.filter((p) => !jwtUser.permissions.includes(p));
      if (missing.length) throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);
    }
    return true;
  }

  private extractToken(req: any): string | undefined {
    const header: string | undefined = req.headers?.authorization;
    if (header?.startsWith('Bearer ')) return header.slice(7);
    return undefined;
  }
}
