import { Controller, Get, Module, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiTags } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import type { Model } from 'mongoose';
import { AccountStatus, USERNAME_REGEX } from '@kickoff/shared';
import { User, type UserDocument } from './schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Public } from '../../common/decorators/auth.decorators.js';
import { escapeRegex, PaginationQuery } from '../../common/utils/pagination.js';

class UsernameQuery {
  @Matches(USERNAME_REGEX, { message: 'Username must be 3-20 characters: letters, numbers and underscore' })
  username: string;
}

@ApiTags('users')
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
  ) {}

  @Public()
  @Get('username-available')
  async available(@Query() q: UsernameQuery) {
    const taken = await this.users.exists({ usernameLower: q.username.toLowerCase() });
    return { username: q.username, available: !taken };
  }

  /** Lightweight autocomplete used for invites, partner selection, global search. */
  @Get('search')
  async search(@Query() q: PaginationQuery) {
    if (!q.search || q.search.length < 2) return [];
    const users = await this.users
      .find({ usernameLower: { $regex: `^${escapeRegex(q.search.toLowerCase())}` }, status: AccountStatus.ACTIVE, isHost: { $ne: true } })
      .select('username role')
      .limit(Math.min(q.limit, 10))
      .lean();
    const profiles = await this.profiles
      .find({ user: { $in: users.map((u) => u._id) } })
      .select('user avatarUrl elo state fullName')
      .lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    return users.map((u) => {
      const p = byUser.get(String(u._id));
      return { id: String(u._id), username: u.username, avatarUrl: p?.avatarUrl, elo: p?.elo, state: p?.state, fullName: p?.fullName };
    });
  }
}

@Module({ controllers: [UsersController] })
export class UsersModule {}
