// Enum value arrays for Mongoose `enum` validators.
import {
  AccountStatus, AdminPermission, ApplicationStatus, FriendshipStatus, GamingPlatform, MatchCategory,
  MatchStatus, MatchType, NotificationType, PostCategory, PrizeStatus, RefundStatus, RegistrationStatus,
  ReportStatus, ReportTarget, ResultStatus, Role, RoomStatus, RoomVisibility, TournamentFormat,
  TournamentStatus, TransactionStatus,
} from '@kickoff/shared';

const v = <T extends Record<string, string>>(o: T) => Object.values(o) as T[keyof T][];

export const ROLES_LIST = v(Role);
export const ACCOUNT_STATUSES = v(AccountStatus);
export const ADMIN_PERMISSIONS = v(AdminPermission);
export const PLATFORMS = v(GamingPlatform);
export const ROOM_VISIBILITIES = v(RoomVisibility);
export const ROOM_STATUSES = v(RoomStatus);
export const MATCH_TYPES = v(MatchType);
export const MATCH_CATEGORIES = v(MatchCategory);
export const MATCH_STATUSES = v(MatchStatus);
export const RESULT_STATUSES = v(ResultStatus);
export const TOURNAMENT_FORMATS = v(TournamentFormat);
export const TOURNAMENT_STATUSES = v(TournamentStatus);
export const REGISTRATION_STATUSES = v(RegistrationStatus);
export const TRANSACTION_STATUSES = v(TransactionStatus);
export const REFUND_STATUSES = v(RefundStatus);
export const PRIZE_STATUSES = v(PrizeStatus);
export const POST_CATEGORIES = v(PostCategory);
export const FRIENDSHIP_STATUSES = v(FriendshipStatus);
export const REPORT_TARGETS = v(ReportTarget);
export const REPORT_STATUSES = v(ReportStatus);
export const APPLICATION_STATUSES = v(ApplicationStatus);
export const NOTIFICATION_TYPES = v(NotificationType);
