// Shared domain constants and types for KickOff Arena.
// Enums are string-valued `as const` objects so they work identically in the
// Mongoose schemas (backend) and in UI code (frontend).

export const Role = {
  PLAYER: 'player',
  ORGANIZER: 'organizer',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super_admin',
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const ROLES = Object.values(Role);

/** Higher rank inherits everything a lower rank can do (except organizer-only ownership rules). */
export const ROLE_RANK: Record<Role, number> = {
  player: 0,
  organizer: 1,
  admin: 2,
  super_admin: 3,
};

export const AccountStatus = {
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  BANNED: 'banned',
} as const;
export type AccountStatus = (typeof AccountStatus)[keyof typeof AccountStatus];

/** Granular admin permissions a Super Admin can grant to individual admins. */
export const AdminPermission = {
  USERS: 'users.manage',
  ORGANIZERS: 'organizers.manage',
  TOURNAMENTS: 'tournaments.manage',
  ROOMS: 'rooms.monitor',
  DISPUTES: 'disputes.resolve',
  MODERATION: 'community.moderate',
  TRANSACTIONS: 'transactions.view',
  REFUNDS: 'refunds.manage',
  PRIZES: 'prizes.manage',
  ANALYTICS: 'analytics.view',
} as const;
export type AdminPermission = (typeof AdminPermission)[keyof typeof AdminPermission];
export const ADMIN_PERMISSIONS = Object.values(AdminPermission);

export const GamingPlatform = {
  MOBILE: 'mobile',
  PS5: 'ps5',
  PS4: 'ps4',
  XBOX: 'xbox',
  PC: 'pc',
  CROSSPLAY: 'crossplay',
} as const;
export type GamingPlatform = (typeof GamingPlatform)[keyof typeof GamingPlatform];
export const GAMING_PLATFORMS = Object.values(GamingPlatform);

export const RoomVisibility = { PUBLIC: 'public', PRIVATE: 'private' } as const;
export type RoomVisibility = (typeof RoomVisibility)[keyof typeof RoomVisibility];

export const RoomStatus = {
  OPEN: 'open',
  FULL: 'full',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
} as const;
export type RoomStatus = (typeof RoomStatus)[keyof typeof RoomStatus];

export const MatchType = {
  FRIENDLY: 'friendly',
  RANKED: 'ranked',
  TWO_V_TWO: '2v2',
} as const;
export type MatchType = (typeof MatchType)[keyof typeof MatchType];

/** Casual matches never touch competitive ELO; ranked/tournament matches do. */
export const MatchCategory = { CASUAL: 'casual', COMPETITIVE: 'competitive', TOURNAMENT: 'tournament' } as const;
export type MatchCategory = (typeof MatchCategory)[keyof typeof MatchCategory];

export const MatchStatus = {
  SCHEDULED: 'scheduled',
  AWAITING_RESULT: 'awaiting_result',
  PENDING_CONFIRMATION: 'pending_confirmation',
  CONFIRMED: 'confirmed',
  DISPUTED: 'disputed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
} as const;
export type MatchStatus = (typeof MatchStatus)[keyof typeof MatchStatus];

export const ResultStatus = {
  PENDING_CONFIRMATION: 'pending_confirmation',
  CONFIRMED: 'confirmed',
  DISPUTED: 'disputed',
  REJECTED: 'rejected',
} as const;
export type ResultStatus = (typeof ResultStatus)[keyof typeof ResultStatus];

export const TournamentFormat = {
  KNOCKOUT: 'knockout',
  LEAGUE: 'league',
  GROUP_KNOCKOUT: 'group_knockout',
  DUO_KNOCKOUT: 'duo_knockout',
} as const;
export type TournamentFormat = (typeof TournamentFormat)[keyof typeof TournamentFormat];

export const TournamentStatus = {
  DRAFT: 'draft',
  PENDING_APPROVAL: 'pending_approval',
  UPCOMING: 'upcoming',
  REGISTRATION_OPEN: 'registration_open',
  REGISTRATION_CLOSED: 'registration_closed',
  ONGOING: 'ongoing',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
} as const;
export type TournamentStatus = (typeof TournamentStatus)[keyof typeof TournamentStatus];

export const RegistrationStatus = {
  PENDING_PAYMENT: 'pending_payment',
  CONFIRMED: 'confirmed',
  CANCELLED: 'cancelled',
  REFUNDED: 'refunded',
} as const;
export type RegistrationStatus = (typeof RegistrationStatus)[keyof typeof RegistrationStatus];

export const TransactionStatus = {
  CREATED: 'created',
  PAID: 'paid',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partially_refunded',
} as const;
export type TransactionStatus = (typeof TransactionStatus)[keyof typeof TransactionStatus];

export const RefundStatus = {
  REQUESTED: 'requested',
  APPROVED: 'approved',
  PROCESSED: 'processed',
  REJECTED: 'rejected',
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];

export const PrizeStatus = {
  REQUESTED: 'requested',
  APPROVED: 'approved',
  PAID: 'paid',
  REJECTED: 'rejected',
} as const;
export type PrizeStatus = (typeof PrizeStatus)[keyof typeof PrizeStatus];

export const PostCategory = {
  LOOKING_FOR_MATCH: 'looking_for_match',
  MATCH_CHALLENGE: 'match_challenge',
  TOURNAMENT_ANNOUNCEMENT: 'tournament_announcement',
  MATCH_RESULTS: 'match_results',
  GENERAL: 'general',
  RECRUITMENT: 'recruitment',
} as const;
export type PostCategory = (typeof PostCategory)[keyof typeof PostCategory];

export const FriendshipStatus = { PENDING: 'pending', ACCEPTED: 'accepted' } as const;
export type FriendshipStatus = (typeof FriendshipStatus)[keyof typeof FriendshipStatus];

export const ReportTarget = { USER: 'user', POST: 'post', COMMENT: 'comment' } as const;
export type ReportTarget = (typeof ReportTarget)[keyof typeof ReportTarget];

export const ReportStatus = { OPEN: 'open', ACTIONED: 'actioned', DISMISSED: 'dismissed' } as const;
export type ReportStatus = (typeof ReportStatus)[keyof typeof ReportStatus];

export const ApplicationStatus = { PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected' } as const;
export type ApplicationStatus = (typeof ApplicationStatus)[keyof typeof ApplicationStatus];

export const NotificationType = {
  ROOM_INVITE: 'room_invite',
  ROOM_JOIN: 'room_join',
  RESULT_SUBMITTED: 'result_submitted',
  RESULT_CONFIRMED: 'result_confirmed',
  RESULT_DISPUTED: 'result_disputed',
  TOURNAMENT_REGISTERED: 'tournament_registered',
  TOURNAMENT_REMINDER: 'tournament_reminder',
  MATCH_SCHEDULED: 'match_scheduled',
  ROUND_ADVANCED: 'round_advanced',
  TOURNAMENT_WINNER: 'tournament_winner',
  PAYMENT_CONFIRMED: 'payment_confirmed',
  REFUND_UPDATE: 'refund_update',
  FRIEND_REQUEST: 'friend_request',
  FRIEND_ACCEPTED: 'friend_accepted',
  NEW_FOLLOWER: 'new_follower',
  POST_LIKE: 'post_like',
  POST_COMMENT: 'post_comment',
  ORGANIZER_APPLICATION: 'organizer_application',
  SYSTEM: 'system',
} as const;
export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
] as const;

export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,20}$/;
export const DEFAULT_ELO = 1000;

/** Realtime socket event names (server -> client unless noted). */
export const SocketEvent = {
  NOTIFICATION: 'notification:new',
  ROOM_UPDATED: 'room:updated',
  ROOM_LIST_CHANGED: 'rooms:changed',
  ROOM_SUBSCRIBE: 'room:subscribe', // client -> server
  ROOM_UNSUBSCRIBE: 'room:unsubscribe', // client -> server
  /** A chat message was posted in a room (sent to the room channel). */
  ROOM_MESSAGE: 'room:message',
  /** Super admins: a registered player joined a platform host room. */
  HOST_JOINED: 'host:joined',
  /** Super admins: a host account, its room or the shift changed. */
  HOST_UPDATED: 'host:updated',
} as const;

/** Platform-run host accounts (HOST-001 … HOST-048), split into three 8-hour shift groups. */
export const HOST_ACCOUNT_COUNT = 48;
export const HOST_GROUPS = ['A', 'B', 'C'] as const;
export type HostGroup = (typeof HOST_GROUPS)[number];
export const HOST_SHIFT_HOURS = 8;
/** Usernames starting with this are kept for platform host accounts. */
export const HOST_USERNAME_PREFIX = 'OfficialHost_';

// ---------- API shapes ----------
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface AuthUser {
  id: string;
  email: string;
  username: string;
  role: Role;
  permissions: AdminPermission[];
  emailVerified: boolean;
  status: AccountStatus;
  avatarUrl?: string;
  profileCompleted: boolean;
}

export interface AuthTokens {
  accessToken: string;
  user: AuthUser;
}
