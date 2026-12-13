import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException,
  Param, Post, Query,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, FriendshipStatus, NotificationType } from '@kickoff/shared';
import { Follow, Friendship, type FollowDocument, type FriendshipDocument } from './schemas/friendship.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { CurrentUser, type JwtUser, PlayerAccount } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { PaginationQuery } from '../../common/utils/pagination.js';

const PROFILE_FIELDS = 'user username fullName avatarUrl state platform efootballId elo competitive casual';

@Injectable()
export class FriendsService {
  constructor(
    @InjectModel(Friendship.name) private readonly friendships: Model<FriendshipDocument>,
    @InjectModel(Follow.name) private readonly follows: Model<FollowDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    private readonly notifications: NotificationsService,
  ) {}

  private async activeUser(id: string) {
    const u = await this.users.findById(id).select('username status isHost').lean();
    if (!u || u.isHost || u.status !== AccountStatus.ACTIVE) throw new NotFoundException('Player not found');
    return u;
  }

  async sendRequest(me: JwtUser, targetId: string) {
    if (me.sub === targetId) throw new BadRequestException('You cannot add yourself');
    await this.activeUser(targetId);
    const pairKey = [me.sub, targetId].sort().join(':');
    const existing = await this.friendships.findOne({ pairKey });
    if (existing) {
      if (existing.status === FriendshipStatus.ACCEPTED) throw new ConflictException('You are already friends');
      if (String(existing.requester) === me.sub) throw new ConflictException('Friend request already sent');
      // They already asked us: sending back accepts it.
      return this.accept(me, String(existing._id));
    }
    try {
      const doc = await this.friendships.create({ requester: me.sub, recipient: targetId, pairKey });
      await this.notifications.notify({
        user: targetId, type: NotificationType.FRIEND_REQUEST, actor: me.sub,
        title: `${me.username} sent you a friend request`, link: '/app/friends?tab=requests',
      });
      return doc.toObject();
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('Friend request already exists');
      throw err;
    }
  }

  async accept(me: JwtUser, id: string) {
    const doc = await this.friendships.findOneAndUpdate(
      { _id: id, recipient: me.sub, status: FriendshipStatus.PENDING },
      { $set: { status: FriendshipStatus.ACCEPTED, acceptedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!doc) throw new NotFoundException('Friend request not found');
    await this.notifications.notify({
      user: doc.requester, type: NotificationType.FRIEND_ACCEPTED, actor: me.sub,
      title: `${me.username} accepted your friend request`, link: `/players/${me.username}`,
    });
    return doc.toObject();
  }

  /** Reject (recipient), cancel (requester) or unfriend (either side). */
  async remove(me: JwtUser, id: string) {
    const doc = await this.friendships.findById(id);
    if (!doc) throw new NotFoundException('Friendship not found');
    if (String(doc.requester) !== me.sub && String(doc.recipient) !== me.sub) throw new ForbiddenException();
    await doc.deleteOne();
    return { ok: true };
  }

  async friendIds(userId: string): Promise<Types.ObjectId[]> {
    const rows = await this.friendships
      .find({ status: FriendshipStatus.ACCEPTED, $or: [{ requester: userId }, { recipient: userId }] })
      .select('requester recipient')
      .lean();
    return rows.map((r) => (String(r.requester) === userId ? r.recipient : r.requester));
  }

  async listFriends(userId: string) {
    const rows = await this.friendships
      .find({ status: FriendshipStatus.ACCEPTED, $or: [{ requester: userId }, { recipient: userId }] })
      .lean();
    const otherIds = rows.map((r) => (String(r.requester) === userId ? r.recipient : r.requester));
    const profiles = await this.profiles.find({ user: { $in: otherIds } }).select(PROFILE_FIELDS).lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    return rows.map((r) => {
      const other = String(r.requester) === userId ? r.recipient : r.requester;
      return { friendshipId: String(r._id), since: r.acceptedAt, profile: byUser.get(String(other)) };
    }).filter((r) => r.profile);
  }

  async listRequests(userId: string) {
    const [incoming, outgoing] = await Promise.all([
      this.friendships.find({ recipient: userId, status: FriendshipStatus.PENDING }).sort({ createdAt: -1 }).lean(),
      this.friendships.find({ requester: userId, status: FriendshipStatus.PENDING }).sort({ createdAt: -1 }).lean(),
    ]);
    const ids = [...incoming.map((r) => r.requester), ...outgoing.map((r) => r.recipient)];
    const profiles = await this.profiles.find({ user: { $in: ids } }).select(PROFILE_FIELDS).lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    return {
      incoming: incoming.map((r) => ({ id: String(r._id), createdAt: (r as any).createdAt, profile: byUser.get(String(r.requester)) })),
      outgoing: outgoing.map((r) => ({ id: String(r._id), createdAt: (r as any).createdAt, profile: byUser.get(String(r.recipient)) })),
    };
  }

  async follow(me: JwtUser, targetId: string) {
    if (me.sub === targetId) throw new BadRequestException('You cannot follow yourself');
    await this.activeUser(targetId);
    try {
      await this.follows.create({ follower: me.sub, following: targetId });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('Already following');
      throw err;
    }
    await Promise.all([
      this.profiles.updateOne({ user: targetId }, { $inc: { followersCount: 1 } }),
      this.profiles.updateOne({ user: me.sub }, { $inc: { followingCount: 1 } }),
    ]);
    await this.notifications.notify({
      user: targetId, type: NotificationType.NEW_FOLLOWER, actor: me.sub,
      title: `${me.username} started following you`, link: `/players/${me.username}`,
    });
    return { ok: true };
  }

  async unfollow(me: JwtUser, targetId: string) {
    const res = await this.follows.deleteOne({ follower: me.sub, following: targetId });
    if (!res.deletedCount) throw new NotFoundException('You are not following this player');
    await Promise.all([
      this.profiles.updateOne({ user: targetId, followersCount: { $gt: 0 } }, { $inc: { followersCount: -1 } }),
      this.profiles.updateOne({ user: me.sub, followingCount: { $gt: 0 } }, { $inc: { followingCount: -1 } }),
    ]);
    return { ok: true };
  }

  async listFollows(userId: string, kind: 'followers' | 'following', page: number, limit: number) {
    const filter = kind === 'followers' ? { following: userId } : { follower: userId };
    const rows = await this.follows.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
    const ids = rows.map((r) => (kind === 'followers' ? r.follower : r.following));
    const profiles = await this.profiles.find({ user: { $in: ids } }).select(PROFILE_FIELDS).lean();
    const total = await this.follows.countDocuments(filter);
    return { items: profiles, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }
}

@ApiTags('friends')
@ApiBearerAuth()
@Controller({ path: 'friends', version: '1' })
export class FriendsController {
  constructor(private readonly friends: FriendsService) {}

  @Get() list(@CurrentUser() u: JwtUser) { return this.friends.listFriends(u.sub); }
  @Get('requests') requests(@CurrentUser() u: JwtUser) { return this.friends.listRequests(u.sub); }
  @PlayerAccount() @Post('requests/:userId') send(@CurrentUser() u: JwtUser, @Param('userId', ParseObjectIdPipe) id: string) { return this.friends.sendRequest(u, id); }
  @PlayerAccount() @Post(':id/accept') accept(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.friends.accept(u, id); }
  @Delete(':id') remove(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.friends.remove(u, id); }

  @PlayerAccount() @Post('follow/:userId') follow(@CurrentUser() u: JwtUser, @Param('userId', ParseObjectIdPipe) id: string) { return this.friends.follow(u, id); }
  @Delete('follow/:userId') unfollow(@CurrentUser() u: JwtUser, @Param('userId', ParseObjectIdPipe) id: string) { return this.friends.unfollow(u, id); }
  @Get('followers') followers(@CurrentUser() u: JwtUser, @Query() q: PaginationQuery) { return this.friends.listFollows(u.sub, 'followers', q.page, q.limit); }
  @Get('following') following(@CurrentUser() u: JwtUser, @Query() q: PaginationQuery) { return this.friends.listFollows(u.sub, 'following', q.page, q.limit); }
}

@Module({ controllers: [FriendsController], providers: [FriendsService], exports: [FriendsService] })
export class FriendsModule {}
