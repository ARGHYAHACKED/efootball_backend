import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, FriendshipStatus, MatchStatus, Role } from '@kickoff/shared';
import { PlayerProfile, type PlayerProfileDocument } from './schemas/player-profile.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Follow, Friendship, type FollowDocument, type FriendshipDocument } from '../friends/schemas/friendship.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { escapeRegex, paginate } from '../../common/utils/pagination.js';
import type { PlayersQuery, UpdateProfileDto } from './dto/profile.dto.js';
import { isReservedHostUsername } from '../hosts/host-utils.js';

/** Fields that count toward profile completion, with the label shown in the UI checklist. */
const COMPLETION_FIELDS: [keyof PlayerProfile, string][] = [
  ['fullName', 'Full name'],
  ['avatarUrl', 'Profile picture'],
  ['state', 'State'],
  ['city', 'City'],
  ['platform', 'Gaming platform'],
  ['efootballId', 'eFootball ID'],
  ['bio', 'Bio'],
  ['phone', 'Phone number'],
];
/** Minimum required before a profile is considered "complete" (can join rooms/tournaments). */
const REQUIRED_FIELDS: (keyof PlayerProfile)[] = ['fullName', 'state', 'platform', 'efootballId'];

export const winRate = (s: { played: number; wins: number }) => (s.played ? Math.round((s.wins / s.played) * 1000) / 10 : 0);

@Injectable()
export class ProfilesService {
  constructor(
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Friendship.name) private readonly friendships: Model<FriendshipDocument>,
    @InjectModel(Follow.name) private readonly follows: Model<FollowDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
  ) {}

  completion(p: Partial<PlayerProfile>) {
    const missing = COMPLETION_FIELDS.filter(([k]) => !p[k]).map(([, label]) => label);
    const percent = Math.round(((COMPLETION_FIELDS.length - missing.length) / COMPLETION_FIELDS.length) * 100);
    return { percent, missing };
  }

  async rankOf(elo: number) {
    return (await this.profiles.countDocuments({ elo: { $gt: elo }, 'competitive.played': { $gt: 0 } })) + 1;
  }

  async getMine(userId: string) {
    const p = await this.profiles.findOne({ user: userId }).lean();
    if (!p) throw new NotFoundException('Profile not found');
    return this.decorate(p, true);
  }

  async update(userId: string, dto: UpdateProfileDto) {
    const profile = await this.profiles.findOne({ user: userId });
    if (!profile) throw new NotFoundException('Profile not found');

    if (dto.username && dto.username !== profile.username) {
      const lower = dto.username.toLowerCase();
      const taken = isReservedHostUsername(dto.username) || (await this.users.exists({ usernameLower: lower, _id: { $ne: userId } }));
      if (taken) throw new ConflictException('Username is taken');
      try {
        await this.users.updateOne({ _id: userId }, { $set: { username: dto.username, usernameLower: lower } });
      } catch (err: any) {
        if (err?.code === 11000) throw new ConflictException('Username is taken');
        throw err;
      }
      profile.username = dto.username;
    }
    const { username: _u, ...rest } = dto;
    Object.assign(profile, rest);
    profile.profileCompleted = REQUIRED_FIELDS.every((f) => Boolean(profile[f]));
    await profile.save();
    return this.decorate(profile.toObject(), true);
  }

  async getPublic(username: string, viewerId?: string) {
    const user = await this.users.findOne({ usernameLower: username.toLowerCase() }).select('status role createdAt isHost').lean();
    // Staff and platform host accounts are not players and have no public player profile.
    if (!user || user.isHost || user.status === AccountStatus.BANNED || (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN)) throw new NotFoundException('Player not found');
    const p = await this.profiles.findOne({ user: user._id }).lean();
    if (!p) throw new NotFoundException('Player not found');
    const result: any = await this.decorate(p, viewerId === String(user._id));
    result.role = user.role;
    result.memberSince = user.createdAt;
    if (viewerId && viewerId !== String(user._id)) {
      const pairKey = [viewerId, String(user._id)].sort().join(':');
      const [follow, friendship] = await Promise.all([
        this.follows.exists({ follower: viewerId, following: user._id }),
        this.friendships.findOne({ pairKey }).lean(),
      ]);
      result.viewer = {
        isFollowing: Boolean(follow),
        friendship: friendship
          ? friendship.status === FriendshipStatus.ACCEPTED
            ? 'friends'
            : String(friendship.requester) === viewerId ? 'request_sent' : 'request_received'
          : 'none',
        friendshipId: friendship ? String(friendship._id) : undefined,
      };
    }
    return result;
  }

  async recentMatches(userId: string, limit = 10) {
    return this.matches
      .find({ participants: new Types.ObjectId(userId), status: { $in: [MatchStatus.CONFIRMED, MatchStatus.PENDING_CONFIRMATION, MatchStatus.DISPUTED, MatchStatus.AWAITING_RESULT] } })
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate('sides.users', 'username')
      .populate('tournament', 'name slug')
      .lean();
  }

  async matchesByUsername(username: string, page: number, limit: number) {
    const user = await this.users.findOne({ usernameLower: username.toLowerCase() }).select('_id').lean();
    if (!user) throw new NotFoundException('Player not found');
    return paginate(this.matches, { participants: user._id, status: MatchStatus.CONFIRMED }, { page, limit }, {
      sort: { confirmedAt: -1 },
      populate: [{ path: 'sides.users', select: 'username' }, { path: 'tournament', select: 'name slug' }],
    });
  }

  async directory(q: PlayersQuery) {
    const filter: Record<string, unknown> = {};
    if (q.state) filter.state = q.state;
    if (q.platform) filter.platform = q.platform;
    if (q.search) filter.$or = [
      { username: { $regex: escapeRegex(q.search), $options: 'i' } },
      { fullName: { $regex: escapeRegex(q.search), $options: 'i' } },
    ];
    const hidden = await this.users.find({ $or: [{ status: AccountStatus.BANNED }, { role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }, { isHost: true }] }).distinct('_id');
    if (hidden.length) filter.user = { $nin: hidden };
    const sort: Record<string, 1 | -1> =
      q.sort === 'newest' ? { createdAt: -1 } : q.sort === 'wins' ? { 'competitive.wins': -1 } : { elo: -1, 'competitive.wins': -1 };
    return paginate(this.profiles, filter, q, {
      sort,
      select: 'user username fullName avatarUrl state city platform elo competitive casual tournamentsWon followersCount',
    });
  }

  /** Players with similar ELO the user doesn't already follow/friend. */
  async recommended(userId: string, limit = 6) {
    const me = await this.profiles.findOne({ user: userId }).select('elo state').lean();
    if (!me) return [];
    const [following, friends] = await Promise.all([
      this.follows.find({ follower: userId }).distinct('following'),
      this.friendships.find({ $or: [{ requester: userId }, { recipient: userId }] }).select('requester recipient').lean(),
    ]);
    const exclude = new Set<string>([userId, ...following.map(String)]);
    friends.forEach((f) => { exclude.add(String(f.requester)); exclude.add(String(f.recipient)); });
    const banned = await this.users.find({ $or: [{ status: { $ne: AccountStatus.ACTIVE } }, { role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }] }).distinct('_id');
    banned.forEach((b) => exclude.add(String(b)));
    return this.profiles.aggregate([
      { $match: { user: { $nin: [...exclude].map((id) => new Types.ObjectId(id)) } } },
      { $addFields: { eloGap: { $abs: { $subtract: ['$elo', me.elo] } }, sameState: { $cond: [{ $eq: ['$state', me.state ?? null] }, 0, 1] } } },
      { $sort: { sameState: 1, eloGap: 1 } },
      { $limit: limit },
      { $project: { user: 1, username: 1, fullName: 1, avatarUrl: 1, state: 1, elo: 1, platform: 1, competitive: 1 } },
    ]);
  }

  private async decorate(p: any, isSelf: boolean) {
    const rank = p.competitive?.played ? await this.rankOf(p.elo) : null;
    const out = {
      ...p,
      id: String(p._id),
      userId: String(p.user),
      rank,
      competitiveWinRate: winRate(p.competitive ?? { played: 0, wins: 0 }),
      casualWinRate: winRate(p.casual ?? { played: 0, wins: 0 }),
      totals: {
        played: (p.casual?.played ?? 0) + (p.competitive?.played ?? 0),
        wins: (p.casual?.wins ?? 0) + (p.competitive?.wins ?? 0),
        losses: (p.casual?.losses ?? 0) + (p.competitive?.losses ?? 0),
        draws: (p.casual?.draws ?? 0) + (p.competitive?.draws ?? 0),
      },
      completion: isSelf ? this.completion(p) : undefined,
    };
    if (!isSelf) delete (out as any).phone;
    return out;
  }
}
