import { Controller, Get, Global, Injectable, Module, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Model } from 'mongoose';
import {
  AccountStatus, AdminPermission, MatchStatus, ResultStatus, Role, RoomStatus, TournamentStatus, TransactionStatus,
} from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { MatchResult, type MatchResultDocument } from '../results/schemas/match-result.schema.js';
import { Room, type RoomDocument } from '../rooms/schemas/room.schema.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { Transaction, type TransactionDocument } from '../payments/schemas/payment.schemas.js';
import { Report, type ReportDocument } from '../reports/schemas/report.schema.js';
import { OrganizerApplication, type OrganizerApplicationDocument } from '../organizer/schemas/organizer-application.schema.js';
import { RequirePermissions, Roles } from '../../common/decorators/auth.decorators.js';

class RangeQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(365) days = 30;
}

const day = (field: string) => ({ $dateToString: { format: '%Y-%m-%d', date: `$${field}`, timezone: 'Asia/Kolkata' } });

/** Fill missing days with zeros so charts have a continuous axis. */
function series(rows: { _id: string; n: number }[], days: number, key = 'value') {
  const map = new Map(rows.map((r) => [r._id, r.n]));
  const out: Record<string, number | string>[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    out.push({ date: d, [key]: map.get(d) ?? 0 });
  }
  return out;
}

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(MatchResult.name) private readonly results: Model<MatchResultDocument>,
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(Transaction.name) private readonly transactions: Model<TransactionDocument>,
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
    @InjectModel(OrganizerApplication.name) private readonly apps: Model<OrganizerApplicationDocument>,
  ) {}

  async overview() {
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const [
      totalPlayers, activePlayers, totalMatches, activeRooms, totalTournaments, pendingApprovals, payment, pendingDisputes, openReports,
      pendingOrganizerApps, suspended,
    ] = await Promise.all([
      this.users.countDocuments({ role: Role.PLAYER, isHost: { $ne: true } }),
      this.users.countDocuments({ role: Role.PLAYER, isHost: { $ne: true }, lastLoginAt: { $gte: since30 }, status: AccountStatus.ACTIVE }),
      this.matches.countDocuments({ status: MatchStatus.CONFIRMED }),
      this.rooms.countDocuments({ status: { $in: [RoomStatus.OPEN, RoomStatus.FULL, RoomStatus.IN_PROGRESS] } }),
      this.tournaments.countDocuments({ status: { $nin: [TournamentStatus.DRAFT] } }),
      this.tournaments.countDocuments({ status: TournamentStatus.PENDING_APPROVAL }),
      this.transactions.aggregate([
        { $match: { status: { $in: [TransactionStatus.PAID, TransactionStatus.PARTIALLY_REFUNDED, TransactionStatus.REFUNDED] } } },
        { $group: { _id: null, volume: { $sum: '$amount' }, refunded: { $sum: '$refundedAmount' }, commission: { $sum: { $cond: [{ $eq: ['$status', TransactionStatus.REFUNDED] }, 0, '$commissionAmount'] } } } },
      ]),
      this.results.countDocuments({ status: ResultStatus.DISPUTED }),
      this.reports.countDocuments({ status: 'open' }),
      this.apps.countDocuments({ status: 'pending' }),
      this.users.countDocuments({ status: { $ne: AccountStatus.ACTIVE } }),
    ]);
    return {
      totalPlayers, activePlayers, totalMatches, activeRooms, totalTournaments, pendingApprovals,
      paymentVolume: payment[0]?.volume ?? 0, refunded: payment[0]?.refunded ?? 0, platformRevenue: payment[0]?.commission ?? 0,
      pendingDisputes, openReports, pendingOrganizerApps, restrictedAccounts: suspended,
    };
  }

  async timeseries(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const [signups, matches, revenue] = await Promise.all([
      this.users.aggregate([{ $match: { createdAt: { $gte: since }, isHost: { $ne: true } } }, { $group: { _id: day('createdAt'), n: { $sum: 1 } } }]),
      this.matches.aggregate([{ $match: { status: MatchStatus.CONFIRMED, confirmedAt: { $gte: since } } }, { $group: { _id: day('confirmedAt'), n: { $sum: 1 } } }]),
      this.transactions.aggregate([
        { $match: { paidAt: { $gte: since }, status: { $in: [TransactionStatus.PAID, TransactionStatus.PARTIALLY_REFUNDED, TransactionStatus.REFUNDED] } } },
        { $group: { _id: day('paidAt'), n: { $sum: '$amount' } } },
      ]),
    ]);
    const s = series(signups, days, 'signups');
    const m = new Map(matches.map((r) => [r._id, r.n]));
    const r = new Map(revenue.map((x) => [x._id, x.n]));
    return s.map((row) => ({ ...row, matches: m.get(row.date as string) ?? 0, revenue: r.get(row.date as string) ?? 0 }));
  }

  async breakdowns() {
    const [tournamentsByStatus, matchesByCategory, playersByState, playersByPlatform, eloDistribution] = await Promise.all([
      this.tournaments.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
      this.matches.aggregate([{ $match: { status: MatchStatus.CONFIRMED } }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
      this.profiles.aggregate([{ $match: { state: { $ne: null } } }, { $group: { _id: '$state', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
      this.profiles.aggregate([{ $match: { platform: { $ne: null } } }, { $group: { _id: '$platform', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
      this.profiles.aggregate([
        { $bucket: { groupBy: '$elo', boundaries: [0, 800, 900, 1000, 1100, 1200, 1300, 1500, 10000], default: 'other', output: { n: { $sum: 1 } } } },
      ]),
    ]);
    const fmt = (rows: { _id: any; n: number }[]) => rows.map((r) => ({ label: String(r._id), value: r.n }));
    const eloLabels: Record<string, string> = { '0': '<800', '800': '800-899', '900': '900-999', '1000': '1000-1099', '1100': '1100-1199', '1200': '1200-1299', '1300': '1300-1499', '1500': '1500+' };
    return {
      tournamentsByStatus: fmt(tournamentsByStatus),
      matchesByCategory: fmt(matchesByCategory),
      playersByState: fmt(playersByState),
      playersByPlatform: fmt(playersByPlatform),
      eloDistribution: eloDistribution.map((b) => ({ label: eloLabels[String(b._id)] ?? String(b._id), value: b.n })),
    };
  }

  async financial(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const [daily, topTournaments, byMethod] = await Promise.all([
      this.transactions.aggregate([
        { $match: { paidAt: { $gte: since }, status: { $in: [TransactionStatus.PAID, TransactionStatus.PARTIALLY_REFUNDED, TransactionStatus.REFUNDED] } } },
        { $group: { _id: day('paidAt'), gross: { $sum: '$amount' }, commission: { $sum: '$commissionAmount' }, refunded: { $sum: '$refundedAmount' } } },
        { $sort: { _id: 1 } },
      ]),
      this.transactions.aggregate([
        { $match: { status: { $in: [TransactionStatus.PAID, TransactionStatus.PARTIALLY_REFUNDED] } } },
        { $group: { _id: '$tournament', gross: { $sum: '$amount' }, commission: { $sum: '$commissionAmount' } } },
        { $sort: { gross: -1 } }, { $limit: 10 },
        { $lookup: { from: 'tournaments', localField: '_id', foreignField: '_id', as: 't' } }, { $unwind: '$t' },
        { $project: { name: '$t.name', gross: 1, commission: 1 } },
      ]),
      this.transactions.aggregate([{ $match: { status: TransactionStatus.PAID } }, { $group: { _id: { $ifNull: ['$method', 'unknown'] }, n: { $sum: '$amount' } } }]),
    ]);
    const map = new Map(daily.map((d) => [d._id, d]));
    const filled = series([], days).map((row) => {
      const d = map.get(row.date as string);
      return { date: row.date, gross: d?.gross ?? 0, commission: d?.commission ?? 0, refunded: d?.refunded ?? 0 };
    });
    return { daily: filled, topTournaments, byMethod: byMethod.map((m) => ({ label: m._id, value: m.n })) };
  }
}

@ApiTags('analytics')
@ApiBearerAuth()
@Controller({ path: 'analytics', version: '1' })
export class AnalyticsController {
  constructor(private readonly service: AnalyticsService) {}

  @Roles(Role.ADMIN) @Get('overview') overview() { return this.service.overview(); }
  @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.ANALYTICS) @Get('timeseries') ts(@Query() q: RangeQuery) { return this.service.timeseries(q.days); }
  @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.ANALYTICS) @Get('breakdowns') breakdowns() { return this.service.breakdowns(); }
  @Roles(Role.SUPER_ADMIN) @Get('financial') financial(@Query() q: RangeQuery) { return this.service.financial(q.days); }
}

@Global()
@Module({ controllers: [AnalyticsController], providers: [AnalyticsService], exports: [AnalyticsService] })
export class AnalyticsModule {}
