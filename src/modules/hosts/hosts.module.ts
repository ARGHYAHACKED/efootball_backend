import { BadRequestException, Body, Controller, Get, Injectable, Module, Param, Patch, Post, Query, type PipeTransform } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@kickoff/shared';
import { CurrentUser, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { RoomsModule } from '../rooms/rooms.module.js';
import { ResultsModule } from '../results/results.module.js';
import { HostsService } from './hosts.service.js';
import { HostShiftService } from './host-shift.service.js';
import { HOST_CODE_REGEX } from './host-utils.js';
import {
  HostDisputeDto, HostListQuery, HostMessageDto, HostPageQuery, HostProfileDto, HostRoomUpdateDto, HostScoreDto, HostSettingsDto, HostStatusDto,
  ShiftControlDto,
} from './dto/host.dto.js';

/** Accepts HOST-001 … HOST-999 (case-insensitive) and normalises to upper case. */
@Injectable()
class HostCodePipe implements PipeTransform<string, string> {
  transform(value: string) {
    const code = String(value ?? '').toUpperCase();
    if (!HOST_CODE_REGEX.test(code)) throw new BadRequestException('Host account IDs look like HOST-001');
    return code;
  }
}

/**
 * Super Admin → Bot Users. Every route requires the super_admin role (AuthGuard);
 * host accounts themselves can never sign in, so they can never call any of this.
 */
@ApiTags('host-accounts')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller({ path: 'super-admin/hosts', version: '1' })
export class HostsController {
  constructor(private readonly hosts: HostsService) {}

  @Get() list(@Query() q: HostListQuery) { return this.hosts.list(q); }
  @Get('summary') summary() { return this.hosts.summary(); }
  @Post('initialize') initialize(@CurrentUser() u: JwtUser) { return this.hosts.ensureAccounts(u); }

  @Get('shift') shift() { return this.hosts.shiftInfo(); }
  @Post('shift') controlShift(@CurrentUser() u: JwtUser, @Body() dto: ShiftControlDto) { return this.hosts.controlShift(u, dto.action, dto.group); }

  @Get(':code') detail(@Param('code', HostCodePipe) code: string) { return this.hosts.detail(code); }
  @Patch(':code/profile')
  profile(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Body() dto: HostProfileDto) { return this.hosts.updateProfile(code, u, dto); }
  @Patch(':code/status')
  status(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Body() dto: HostStatusDto) { return this.hosts.setStatus(code, u, dto); }
  @Patch(':code/settings')
  settings(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Body() dto: HostSettingsDto) { return this.hosts.updateSettings(code, u, dto); }

  @Post(':code/room/open') openRoom(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string) { return this.hosts.openRoom(code, u); }
  @Post(':code/room/close') closeRoom(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string) { return this.hosts.closeRoom(code, u); }
  @Patch(':code/room')
  updateRoom(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Body() dto: HostRoomUpdateDto) { return this.hosts.updateRoom(code, u, dto); }
  @Post(':code/room/start') start(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string) { return this.hosts.startMatch(code, u); }
  @Get(':code/rooms') rooms(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) { return this.hosts.roomHistory(code, q); }

  @Get(':code/players') players(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) { return this.hosts.players(code, q); }

  @Get(':code/notifications') notifications(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) { return this.hosts.listNotifications(code, q); }
  @Patch(':code/notifications/read-all') readAll(@Param('code', HostCodePipe) code: string) { return this.hosts.markAllNotificationsRead(code); }
  @Patch(':code/notifications/:id/read')
  read(@Param('code', HostCodePipe) code: string, @Param('id', ParseObjectIdPipe) id: string) { return this.hosts.markNotificationRead(code, id); }

  @Get(':code/matches') matches(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) { return this.hosts.listMatches(code, q); }
  @Post(':code/matches/:matchId/result')
  submit(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Param('matchId', ParseObjectIdPipe) matchId: string, @Body() dto: HostScoreDto) {
    return this.hosts.submitResult(code, u, matchId, dto);
  }
  @Post(':code/results/:resultId/confirm')
  confirm(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Param('resultId', ParseObjectIdPipe) resultId: string) {
    return this.hosts.confirmResult(code, u, resultId);
  }
  @Post(':code/results/:resultId/dispute')
  dispute(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Param('resultId', ParseObjectIdPipe) resultId: string, @Body() dto: HostDisputeDto) {
    return this.hosts.disputeResult(code, u, resultId, dto.reason);
  }

  @Get(':code/messages')
  messages(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) {
    if (q.room && !/^[a-f0-9]{24}$/i.test(q.room)) throw new BadRequestException('Invalid room id');
    return this.hosts.messages(code, q.room);
  }
  @Post(':code/rooms/:roomId/messages')
  postMessage(@CurrentUser() u: JwtUser, @Param('code', HostCodePipe) code: string, @Param('roomId', ParseObjectIdPipe) roomId: string, @Body() dto: HostMessageDto) {
    return this.hosts.postMessage(code, u, roomId, dto.body);
  }

  @Get(':code/activity') activity(@Param('code', HostCodePipe) code: string, @Query() q: HostPageQuery) { return this.hosts.activityLog(code, q); }
}

@Module({
  imports: [RoomsModule, ResultsModule],
  controllers: [HostsController],
  providers: [HostsService, HostShiftService],
  exports: [HostsService, HostShiftService],
})
export class HostsModule {}
