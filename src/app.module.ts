import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import configuration from './config/configuration.js';
import { DatabaseModule } from './database/database.module.js';
import { ModelsModule } from './database/models.module.js';
import { AuthGuard } from './common/guards/auth.guard.js';
import { MaintenanceGuard } from './common/guards/maintenance.guard.js';
import { AuditModule } from './modules/audit/audit.service.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthController } from './health.controller.js';
import { DomainEventsModule } from './common/events/domain-events.js';
import { UploadsModule } from './modules/uploads/uploads.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { ProfilesModule } from './modules/profiles/profiles.module.js';
import { FriendsModule } from './modules/friends/friends.module.js';
import { MatchesModule } from './modules/matches/matches.module.js';
import { ResultsModule } from './modules/results/results.module.js';
import { RoomsModule } from './modules/rooms/rooms.module.js';
import { LeaderboardModule } from './modules/leaderboard/leaderboard.module.js';
import { TournamentsModule } from './modules/tournaments/tournaments.module.js';
import { RegistrationsModule } from './modules/registrations/registrations.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { CommunityModule } from './modules/community/community.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { OrganizerModule } from './modules/organizer/organizer.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { SuperAdminModule } from './modules/super-admin/super-admin.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { TrafficModule } from './modules/traffic/traffic.module.js';
import { BlogModule } from './modules/blog/blog.module.js';
import { SeoModule } from './modules/seo/seo.module.js';
import { SupportModule } from './modules/support/support.module.js';
import { HostsModule } from './modules/hosts/hosts.module.js';

export const featureModules = [
  UsersModule,
  ProfilesModule,
  FriendsModule,
  MatchesModule,
  ResultsModule,
  RoomsModule,
  LeaderboardModule,
  TournamentsModule,
  RegistrationsModule,
  PaymentsModule,
  CommunityModule,
  ReportsModule,
  OrganizerModule,
  AdminModule,
  SuperAdminModule,
  AnalyticsModule,
  TrafficModule,
  BlogModule,
  SeoModule,
  SupportModule,
  HostsModule,
];

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration], envFilePath: ['.env'] }),
    ThrottlerModule.forRoot({ throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }], skipIf: () => process.env.NODE_ENV === 'test' }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    DomainEventsModule,
    UploadsModule,
    ModelsModule,
    AuditModule,
    SettingsModule,
    NotificationsModule,
    AuthModule,
    ...featureModules,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
  ],
})
export class AppModule {}
