import { Global, Logger, Module, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, MongooseModule } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { User, UserSchema } from '../modules/users/schemas/user.schema.js';
import { Session, SessionSchema } from '../modules/auth/schemas/session.schema.js';
import { PlayerProfile, PlayerProfileSchema } from '../modules/profiles/schemas/player-profile.schema.js';
import { Follow, FollowSchema, Friendship, FriendshipSchema } from '../modules/friends/schemas/friendship.schema.js';
import { Room, RoomParticipant, RoomParticipantSchema, RoomSchema } from '../modules/rooms/schemas/room.schema.js';
import { Match, MatchSchema } from '../modules/matches/schemas/match.schema.js';
import { MatchEvidence, MatchEvidenceSchema, MatchResult, MatchResultSchema } from '../modules/results/schemas/match-result.schema.js';
import {
  Tournament, TournamentMatch, TournamentMatchSchema, TournamentRound, TournamentRoundSchema, TournamentSchema,
} from '../modules/tournaments/schemas/tournament.schema.js';
import { TournamentRegistration, TournamentRegistrationSchema } from '../modules/registrations/schemas/registration.schema.js';
import {
  PrizeDistribution, PrizeDistributionSchema, Refund, RefundSchema, Transaction, TransactionSchema,
} from '../modules/payments/schemas/payment.schemas.js';
import { Comment, CommentSchema, Like, LikeSchema, Post, PostSchema } from '../modules/community/schemas/community.schemas.js';
import { Notification, NotificationSchema } from '../modules/notifications/schemas/notification.schema.js';
import { Report, ReportSchema } from '../modules/reports/schemas/report.schema.js';
import { OrganizerApplication, OrganizerApplicationSchema } from '../modules/organizer/schemas/organizer-application.schema.js';
import { PlatformSettings, PlatformSettingsSchema } from '../modules/settings/schemas/platform-settings.schema.js';
import { AuditLog, AuditLogSchema } from '../modules/audit/schemas/audit-log.schema.js';
import { RoomMessage, RoomMessageSchema } from '../modules/rooms/schemas/room-message.schema.js';
import {
  HostAccount, HostAccountSchema, HostActivity, HostActivitySchema, HostJoinEvent, HostJoinEventSchema, HostShiftState, HostShiftStateSchema,
} from '../modules/hosts/schemas/host.schemas.js';

const models = MongooseModule.forFeature([
  { name: User.name, schema: UserSchema },
  { name: Session.name, schema: SessionSchema },
  { name: PlayerProfile.name, schema: PlayerProfileSchema },
  { name: Friendship.name, schema: FriendshipSchema },
  { name: Follow.name, schema: FollowSchema },
  { name: Room.name, schema: RoomSchema },
  { name: RoomParticipant.name, schema: RoomParticipantSchema },
  { name: Match.name, schema: MatchSchema },
  { name: MatchResult.name, schema: MatchResultSchema },
  { name: MatchEvidence.name, schema: MatchEvidenceSchema },
  { name: Tournament.name, schema: TournamentSchema },
  { name: TournamentRegistration.name, schema: TournamentRegistrationSchema },
  { name: TournamentRound.name, schema: TournamentRoundSchema },
  { name: TournamentMatch.name, schema: TournamentMatchSchema },
  { name: Transaction.name, schema: TransactionSchema },
  { name: Refund.name, schema: RefundSchema },
  { name: PrizeDistribution.name, schema: PrizeDistributionSchema },
  { name: Post.name, schema: PostSchema },
  { name: Comment.name, schema: CommentSchema },
  { name: Like.name, schema: LikeSchema },
  { name: Notification.name, schema: NotificationSchema },
  { name: Report.name, schema: ReportSchema },
  { name: OrganizerApplication.name, schema: OrganizerApplicationSchema },
  { name: PlatformSettings.name, schema: PlatformSettingsSchema },
  { name: AuditLog.name, schema: AuditLogSchema },
  { name: RoomMessage.name, schema: RoomMessageSchema },
  { name: HostAccount.name, schema: HostAccountSchema },
  { name: HostShiftState.name, schema: HostShiftStateSchema },
  { name: HostJoinEvent.name, schema: HostJoinEventSchema },
  { name: HostActivity.name, schema: HostActivitySchema },
]);

/**
 * Registers every Mongoose model once, globally, so feature modules can inject any model.
 * On boot it waits until every index exists: unique indexes are what enforce
 * duplicate-join / duplicate-like / duplicate-registration rules, so the API
 * must not serve requests before they are built.
 */
@Global()
@Module({ imports: [models], exports: [models] })
export class ModelsModule implements OnModuleInit {
  private readonly logger = new Logger('Indexes');
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async onModuleInit() {
    const started = Date.now();
    await Promise.all(Object.values(this.connection.models).map((m) => m.init()));
    this.logger.log(`Indexes ready for ${Object.keys(this.connection.models).length} collections in ${Date.now() - started}ms`);
  }
}
