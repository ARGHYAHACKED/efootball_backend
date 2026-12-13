import { Body, Controller, Delete, Get, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AdminPermission, Role } from '@kickoff/shared';
import { RoomsService } from './rooms.service.js';
import { CreateRoomDto, InviteDto, JoinRoomDto, RoomListQuery, UpdateRoomDto } from './dto/room.dto.js';
import { CurrentUser, OptionalAuth, Public, RequirePermissions, Roles, type JwtUser, PlayerAccount } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { ROOM_VISIBILITIES } from '../../common/utils/enums.js';

class MessageDto {
  @IsString() @MinLength(1) @MaxLength(1000) body: string;
}
class CodeQuery {
  @IsOptional() @IsString() @MaxLength(40) code?: string;
}
class AdminRoomQuery extends RoomListQuery {
  @IsOptional() @IsIn(ROOM_VISIBILITIES) visibility?: string;
}

@ApiTags('rooms')
@Controller({ path: 'rooms', version: '1' })
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Public()
  @Get()
  list(@Query() q: RoomListQuery) {
    return this.rooms.listPublic(q);
  }

  @ApiBearerAuth()
  @Get('mine')
  mine(@CurrentUser() u: JwtUser) {
    return this.rooms.listMine(u.sub);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.ROOMS)
  @Get('admin/all')
  all(@Query() q: AdminRoomQuery) {
    return this.rooms.listAll(q);
  }

  @ApiBearerAuth()
  @PlayerAccount()
  @Post()
  create(@CurrentUser() u: JwtUser, @Body() dto: CreateRoomDto) {
    return this.rooms.create(u, dto);
  }

  @OptionalAuth()
  @Get(':id')
  get(@CurrentUser() u: JwtUser | undefined, @Param('id', ParseObjectIdPipe) id: string, @Query() q: CodeQuery) {
    return this.rooms.getForUser(id, u, q.code);
  }

  @ApiBearerAuth()
  @Patch(':id')
  update(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateRoomDto) {
    return this.rooms.update(id, u, dto);
  }

  @ApiBearerAuth()
  @PlayerAccount()
  @Post(':id/join')
  join(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: JoinRoomDto) {
    return this.rooms.join(id, u, dto.code);
  }

  @ApiBearerAuth()
  @Post(':id/leave')
  leave(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.rooms.leave(id, u);
  }

  @ApiBearerAuth()
  @Delete(':id/participants/:userId')
  kick(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Param('userId', ParseObjectIdPipe) userId: string) {
    return this.rooms.kick(id, u, userId);
  }

  @ApiBearerAuth()
  @PlayerAccount()
  @Post(':id/invite')
  invite(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: InviteDto) {
    return this.rooms.invite(id, u, dto.userIds);
  }

  @ApiBearerAuth()
  @Post(':id/start')
  start(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.rooms.start(id, u);
  }

  @ApiBearerAuth()
  @Post(':id/close')
  close(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.rooms.close(id, u);
  }

  @ApiBearerAuth()
  @Get(':id/messages')
  messages(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.rooms.listMessages(id, u);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post(':id/messages')
  postMessage(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: MessageDto) {
    return this.rooms.postMessage(id, u, dto.body);
  }
}

@Module({ controllers: [RoomsController], providers: [RoomsService], exports: [RoomsService] })
export class RoomsModule {}
