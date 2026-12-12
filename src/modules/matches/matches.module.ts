import { Controller, Get, Global, Module, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { MatchesService } from './matches.service.js';
import { CurrentUser, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { AdminPermission, Role } from '@kickoff/shared';
import { PaginationQuery } from '../../common/utils/pagination.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { MATCH_CATEGORIES, MATCH_STATUSES } from '../../common/utils/enums.js';

class MatchListQuery extends PaginationQuery {
  @IsOptional() @IsIn(MATCH_STATUSES) status?: string;
  @IsOptional() @IsIn(MATCH_CATEGORIES) category?: string;
}

@ApiTags('matches')
@ApiBearerAuth()
@Controller({ path: 'matches', version: '1' })
export class MatchesController {
  constructor(private readonly matches: MatchesService) {}

  @Get()
  mine(@CurrentUser() user: JwtUser, @Query() q: MatchListQuery) {
    return this.matches.listMine(user.sub, q);
  }

  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.DISPUTES)
  @Get('admin/all')
  all(@Query() q: MatchListQuery) {
    return this.matches.listAll(q);
  }

  @Get(':id')
  get(@CurrentUser() user: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.matches.getForUser(id, user);
  }
}

@Global()
@Module({ controllers: [MatchesController], providers: [MatchesService], exports: [MatchesService] })
export class MatchesModule {}
