import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Types } from 'mongoose';
import type { Model, PipelineStage } from 'mongoose';
import { AccountStatus, INDIAN_STATES, MatchCategory, MatchStatus, Role, type Paginated } from '@kickoff/shared';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { FriendsService, FriendsModule } from '../friends/friends.module.js';
import { CurrentUser, OptionalAuth, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery, paginateAggregate } from '../../common/utils/pagination.js';

const SCOPES = ['overall', 'weekly', 'monthly', 'state', 'friends', 'tournament'] as const;
type Scope = (typeof SCOPES)[number];

class LeaderboardQuery extends PaginationQuery {
  @IsOptional() @IsIn(SCOPES) scope: Scope = 'overall';
  @IsOptional() @IsIn(INDIAN_STATES as readonly string[]) state?: string;
}

const PROFILE_PROJECTION = {
  user: 1, username: 1, fullName: 1, avatarUrl: 1, state: 1, platform: 1, elo: 1, peakElo: 1, currentStreak: 1,
  tournamentsWon: 1, tournamentsPlayed: 1, competitive: 1,
};

const withWinRate: PipelineStage = {
  $addFields: {
    winRate: {
      $cond: [{ $gt: ['$competitive.played', 0] }, { $round: [{ $multiply: [{ $divide: ['$competitive.wins', '$competitive.played'] }, 100] }, 1] }, 0],
    },
  },
};

/**
 * Leaderboards are computed only from CONFIRMED competitive and tournament matches.
 * Casual friendlies never affect rankings.
 */
@Injectable()
export class LeaderboardService {
  private cache = new Map<string, { at: number; value: unknown }>();

  constructor(
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly friends: FriendsService,
  ) {}

  private async cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
    const value = await fn();
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 500) this.cache.clear();
    return value;
  }

  private async excludedUsers() {
    // Banned players, staff and platform host accounts (none of them are players) never appear on boards.
    return this.users.find({ $or: [{ status: AccountStatus.BANNED }, { role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }, { isHost: true }] }).distinct('_id');
  }

  async get(q: LeaderboardQuery, viewer?: JwtUser): Promise<Paginated<any> & { scope: Scope; period?: { from: Date; to: Date } }> {
    switch (q.scope) {
      case 'weekly':
      case 'monthly':
        return this.cached(`${q.scope}:${q.state ?? ''}:${q.page}:${q.limit}`, 60_000, () => this.periodBoard(q));
      case 'friends':
        if (!viewer) return { items: [], total: 0, page: 1, limit: q.limit, pages: 1, scope: 'friends' };
        return this.friendsBoard(q, viewer.sub);
      case 'tournament':
        return this.cached(`tournament:${q.page}:${q.limit}`, 60_000, () => this.tournamentBoard(q));
      case 'state':
      case 'overall':
      default:
        return this.cached(`overall:${q.state ?? ''}:${q.search ?? ''}:${q.page}:${q.limit}`, 30_000, () => this.overall(q));
    }
  }

  private async overall(q: LeaderboardQuery) {
    const match: Record<string, unknown> = { 'competitive.played': { $gt: 0 }, user: { $nin: await this.excludedUsers() } };
    if (q.state) match.state = q.state;
    if (q.search) match.username = { $regex: q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    const res = await paginateAggregate(this.profiles, [
      { $match: match },
      { $sort: { elo: -1, 'competitive.wins': -1, _id: 1 } },
      { $project: PROFILE_PROJECTION },
      withWinRate,
    ], q);
    // Overall rank is the position in the unfiltered ELO order.
    const items = await Promise.all(res.items.map(async (p: any, i: number) => ({
      ...p,
      rank: q.search || q.state
        ? (await this.profiles.countDocuments({ 'competitive.played': { $gt: 0 }, elo: { $gt: p.elo }, user: match.user as any, ...(q.state ? { state: q.state } : {}) })) + 1
        : (q.page - 1) * q.limit + i + 1,
    })));
    return { ...res, items, scope: q.state ? 'state' as Scope : 'overall' as Scope };
  }

  private async friendsBoard(q: LeaderboardQuery, userId: string) {
    const ids = [...(await this.friends.friendIds(userId)), new Types.ObjectId(userId)];
    const res = await paginateAggregate(this.profiles, [
      { $match: { user: { $in: ids } } },
      { $sort: { elo: -1, 'competitive.wins': -1 } },
      { $project: PROFILE_PROJECTION },
      withWinRate,
    ], q);
    return { ...res, items: res.items.map((p: any, i: number) => ({ ...p, rank: (q.page - 1) * q.limit + i + 1 })), scope: 'friends' as Scope };
  }

  /** ELO gained and record over the last 7 / 30 days, from confirmed competitive matches. */
  private async periodBoard(q: LeaderboardQuery) {
    const days = q.scope === 'weekly' ? 7 : 30;
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    const excluded = await this.excludedUsers();
    const pipeline: PipelineStage[] = [
      { $match: { status: MatchStatus.CONFIRMED, category: { $in: [MatchCategory.COMPETITIVE, MatchCategory.TOURNAMENT] }, confirmedAt: { $gte: from, $lte: to } } },
      { $project: { eloChanges: 1, sides: 1, winnerSide: 1 } },
      { $unwind: '$eloChanges' },
      {
        $addFields: {
          side: { $cond: [{ $in: ['$eloChanges.user', { $arrayElemAt: ['$sides.users', 0] }] }, 0, 1] },
          scoreA: { $arrayElemAt: ['$sides.score', 0] },
          scoreB: { $arrayElemAt: ['$sides.score', 1] },
        },
      },
      {
        $addFields: {
          gf: { $cond: [{ $eq: ['$side', 0] }, '$scoreA', '$scoreB'] },
          ga: { $cond: [{ $eq: ['$side', 0] }, '$scoreB', '$scoreA'] },
        },
      },
      {
        $group: {
          _id: '$eloChanges.user',
          eloGain: { $sum: { $subtract: ['$eloChanges.after', '$eloChanges.before'] } },
          played: { $sum: 1 },
          wins: { $sum: { $cond: [{ $gt: ['$gf', '$ga'] }, 1, 0] } },
          draws: { $sum: { $cond: [{ $eq: ['$gf', '$ga'] }, 1, 0] } },
          losses: { $sum: { $cond: [{ $lt: ['$gf', '$ga'] }, 1, 0] } },
        },
      },
      { $match: { _id: { $nin: excluded } } },
      { $lookup: { from: 'playerProfiles', localField: '_id', foreignField: 'user', as: 'profile' } },
      { $unwind: '$profile' },
      ...(q.state ? [{ $match: { 'profile.state': q.state } } as PipelineStage] : []),
      { $sort: { eloGain: -1, wins: -1, played: -1, _id: 1 } },
      {
        $project: {
          user: '$_id', username: '$profile.username', fullName: '$profile.fullName', avatarUrl: '$profile.avatarUrl',
          state: '$profile.state', elo: '$profile.elo', tournamentsWon: '$profile.tournamentsWon',
          eloGain: 1,
          competitive: { played: '$played', wins: '$wins', draws: '$draws', losses: '$losses' },
          winRate: { $cond: [{ $gt: ['$played', 0] }, { $round: [{ $multiply: [{ $divide: ['$wins', '$played'] }, 100] }, 1] }, 0] },
        },
      },
    ];
    const res = await paginateAggregate(this.matches, pipeline, q);
    return {
      ...res, items: res.items.map((p: any, i: number) => ({ ...p, rank: (q.page - 1) * q.limit + i + 1 })),
      scope: q.scope, period: { from, to },
    };
  }

  private async tournamentBoard(q: LeaderboardQuery) {
    const res = await paginateAggregate(this.profiles, [
      { $match: { tournamentsPlayed: { $gt: 0 }, user: { $nin: await this.excludedUsers() } } },
      { $sort: { tournamentsWon: -1, tournamentsPlayed: -1, elo: -1 } },
      { $project: { ...PROFILE_PROJECTION, achievements: { $filter: { input: '$achievements', as: 'a', cond: '$$a.verified' } } } },
      withWinRate,
    ], q);
    return { ...res, items: res.items.map((p: any, i: number) => ({ ...p, rank: (q.page - 1) * q.limit + i + 1 })), scope: 'tournament' as Scope };
  }
}

@ApiTags('leaderboard')
@Controller({ path: 'leaderboard', version: '1' })
export class LeaderboardController {
  constructor(private readonly service: LeaderboardService) {}

  @OptionalAuth()
  @Get()
  get(@Query() q: LeaderboardQuery, @CurrentUser() user?: JwtUser) {
    return this.service.get(q, user);
  }
}

@Module({ imports: [FriendsModule], controllers: [LeaderboardController], providers: [LeaderboardService], exports: [LeaderboardService] })
export class LeaderboardModule {}
