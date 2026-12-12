import { Body, Controller, Get, Global, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { AdminPermission, Role } from '@kickoff/shared';
import { TournamentsService } from './tournaments.service.js';
import { TournamentEngine } from './tournament-engine.service.js';
import {
  CreateTournamentDto, ManagersDto, ReasonDto, ReviewDto, ScheduleMatchDto, TournamentListQuery, UpdateTournamentDto,
} from './dto/tournament.dto.js';
import { CurrentUser, OptionalAuth, Public, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';

class FeaturedDto {
  @IsBoolean() featured: boolean;
}

@ApiTags('tournaments')
@Controller({ path: 'tournaments', version: '1' })
export class TournamentsController {
  constructor(private readonly service: TournamentsService, private readonly engine: TournamentEngine) {}

  @Public()
  @Get()
  list(@Query() q: TournamentListQuery) {
    return this.service.list(q);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Get('managed')
  managed(@CurrentUser() u: JwtUser, @Query() q: TournamentListQuery) {
    return this.service.listManaged(u, q);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.TOURNAMENTS)
  @Get('admin/all')
  all(@CurrentUser() u: JwtUser, @Query() q: TournamentListQuery) {
    return this.service.listManaged(u, q, true);
  }

  @OptionalAuth()
  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() u?: JwtUser) {
    return this.service.get(id, u);
  }

  @Public()
  @Get(':id/participants')
  participants(@Param('id', ParseObjectIdPipe) id: string) {
    return this.service.participants(id);
  }

  @Public()
  @Get(':id/bracket')
  bracket(@Param('id', ParseObjectIdPipe) id: string) {
    return this.engine.bracket(id);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post()
  create(@CurrentUser() u: JwtUser, @Body() dto: CreateTournamentDto) {
    return this.service.create(u, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Patch(':id')
  update(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateTournamentDto) {
    return this.service.update(id, u, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post(':id/submit')
  submit(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.submit(id, u);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.TOURNAMENTS)
  @Post(':id/review')
  review(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewDto) {
    return this.service.review(id, u, dto.action, dto.reason);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.TOURNAMENTS)
  @Post(':id/featured')
  featured(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: FeaturedDto) {
    return this.service.setFeatured(id, u, dto.featured);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post(':id/close-registration')
  closeRegistration(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.closeRegistration(id, u);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post(':id/start')
  async start(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    await this.service.findManageable(id, u);
    return this.engine.start(id, u);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post(':id/cancel')
  cancel(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReasonDto) {
    return this.service.cancel(id, u, dto.reason);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Post(':id/managers')
  managers(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ManagersDto) {
    return this.service.setManagers(id, u, dto.userIds);
  }

  @ApiBearerAuth()
  @Roles(Role.ORGANIZER)
  @Patch('fixtures/:fixtureId/schedule')
  schedule(@CurrentUser() u: JwtUser, @Param('fixtureId', ParseObjectIdPipe) id: string, @Body() dto: ScheduleMatchDto) {
    return this.service.scheduleMatch(id, u, dto.scheduledAt);
  }
}

@Global()
@Module({ controllers: [TournamentsController], providers: [TournamentsService, TournamentEngine], exports: [TournamentsService, TournamentEngine] })
export class TournamentsModule {}
