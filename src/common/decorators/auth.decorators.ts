import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AdminPermission, Role } from '@kickoff/shared';

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'roles';
export const PERMISSIONS_KEY = 'permissions';
export const OPTIONAL_AUTH_KEY = 'optionalAuth';

/** Route needs no authentication. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Route is public, but if a valid token is supplied the user is attached. */
export const OptionalAuth = () => SetMetadata(OPTIONAL_AUTH_KEY, true);

/**
 * Minimum role(s) allowed. Roles are hierarchical: listing `admin` also
 * allows `super_admin`. Listing `organizer` allows organizer, admin and super admin.
 */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** Admin-level granular permissions (super admins bypass). */
export const RequirePermissions = (...perms: AdminPermission[]) => SetMetadata(PERMISSIONS_KEY, perms);

export interface JwtUser {
  sub: string;
  role: Role;
  permissions: AdminPermission[];
  username: string;
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): JwtUser | undefined => {
  return ctx.switchToHttp().getRequest().user;
});
