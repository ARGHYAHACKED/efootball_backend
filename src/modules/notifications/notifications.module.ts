import { Controller, Delete, Get, Global, Module, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBooleanString, IsOptional } from 'class-validator';
import { NotificationsService } from './notifications.service.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { MailService } from './mail.service.js';
import { CurrentUser, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery } from '../../common/utils/pagination.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';

class NotificationQuery extends PaginationQuery {
  @IsOptional() @IsBooleanString() unread?: string;
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller({ path: 'notifications', version: '1' })
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: JwtUser, @Query() q: NotificationQuery) {
    return this.service.list(user.sub, q.page, q.limit, q.unread === 'true');
  }

  @Get('unread-count')
  async unread(@CurrentUser() user: JwtUser) {
    return { count: await this.service.unreadCount(user.sub) };
  }

  @Patch('read-all')
  readAll(@CurrentUser() user: JwtUser) {
    return this.service.markAllRead(user.sub);
  }

  @Patch(':id/read')
  read(@CurrentUser() user: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.markRead(user.sub, id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.remove(user.sub, id);
  }
}

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, RealtimeGateway, MailService],
  exports: [NotificationsService, RealtimeGateway, MailService],
})
export class NotificationsModule {}
