import { Body, Controller, Get, Module, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ProfilesService } from './profiles.service.js';
import { PlayersQuery, UpdateProfileDto } from './dto/profile.dto.js';
import { CurrentUser, OptionalAuth, Public, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery } from '../../common/utils/pagination.js';

@ApiTags('profiles')
@Controller({ path: 'profiles', version: '1' })
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Public()
  @Get()
  directory(@Query() q: PlayersQuery) {
    return this.profiles.directory(q);
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentUser() user: JwtUser) {
    return this.profiles.getMine(user.sub);
  }

  @ApiBearerAuth()
  @Patch('me')
  update(@CurrentUser() user: JwtUser, @Body() dto: UpdateProfileDto) {
    return this.profiles.update(user.sub, dto);
  }

  @ApiBearerAuth()
  @Get('me/recommended')
  recommended(@CurrentUser() user: JwtUser) {
    return this.profiles.recommended(user.sub);
  }

  @ApiBearerAuth()
  @Get('me/recent-matches')
  recent(@CurrentUser() user: JwtUser) {
    return this.profiles.recentMatches(user.sub);
  }

  @OptionalAuth()
  @Get(':username')
  get(@Param('username') username: string, @CurrentUser() user?: JwtUser) {
    return this.profiles.getPublic(username, user?.sub);
  }

  @Public()
  @Get(':username/matches')
  matches(@Param('username') username: string, @Query() q: PaginationQuery) {
    return this.profiles.matchesByUsername(username, q.page, q.limit);
  }
}

@Module({ controllers: [ProfilesController], providers: [ProfilesService], exports: [ProfilesService] })
export class ProfilesModule {}
