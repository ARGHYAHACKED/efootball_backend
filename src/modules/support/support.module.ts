import { Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Types, type HydratedDocument, type Model } from 'mongoose';
import { NotificationType, Role } from '@kickoff/shared';
import { CurrentUser, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { escapeRegex } from '../../common/utils/pagination.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeGateway } from '../notifications/realtime.gateway.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';

/** Socket event sent when a support request changes, so open pages refresh at once. */
export const SUPPORT_UPDATED = 'support:updated';

export const SUPPORT_CATEGORIES = ['account', 'tournament', 'match_result', 'payment', 'bug', 'feedback', 'other'] as const;
export const SUPPORT_STATUSES = ['open', 'answered', 'resolved', 'closed'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/** How many unanswered tickets one user may have at once (stops flooding). */
const MAX_OPEN_PER_USER = 5;

@Schema({ _id: true, timestamps: { createdAt: true, updatedAt: false } })
export class SupportMessage {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true }) author: Types.ObjectId;
  /** true when written by the support team. */
  @Prop({ default: false }) staff: boolean;
  @Prop({ required: true }) body: string;
  createdAt?: Date;
}
const SupportMessageSchema = SchemaFactory.createForClass(SupportMessage);

@Schema({ collection: 'support_tickets', timestamps: true })
export class SupportTicket {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true }) user: Types.ObjectId;
  @Prop({ required: true }) subject: string;
  @Prop({ required: true, enum: SUPPORT_CATEGORIES }) category: string;
  @Prop({ type: String, required: true, enum: SUPPORT_STATUSES, default: 'open', index: true }) status: SupportStatus;
  @Prop({ type: [SupportMessageSchema], default: [] }) messages: SupportMessage[];
  /** Last time the user wrote (drives "waiting for us" sorting). */
  @Prop({ default: () => new Date(), index: true }) lastUserMessageAt: Date;
  @Prop() lastStaffMessageAt?: Date;
  /** The user has not yet read the latest staff reply. */
  @Prop({ default: false }) unreadForUser: boolean;
  /** The support team has not yet read the latest user message. */
  @Prop({ default: true, index: true }) unreadForStaff: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type SupportTicketDocument = HydratedDocument<SupportTicket>;
export const SupportTicketSchema = SchemaFactory.createForClass(SupportTicket);
SupportTicketSchema.index({ status: 1, updatedAt: -1 });

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class CreateTicketDto {
  @Transform(trim) @IsString() @MinLength(4) @MaxLength(120) subject: string;
  @IsIn(SUPPORT_CATEGORIES) category: string;
  @Transform(trim) @IsString() @MinLength(10) @MaxLength(4000) message: string;
}
class ReplyDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(4000) message: string;
}
class StaffReplyDto extends ReplyDto {
  @IsOptional() @IsIn(SUPPORT_STATUSES) status?: SupportStatus;
}
class StatusDto {
  @IsIn(SUPPORT_STATUSES) status: SupportStatus;
}
class AdminListQuery {
  @IsOptional() @IsIn([...SUPPORT_STATUSES, 'all']) status?: string;
  @IsOptional() @IsIn(SUPPORT_CATEGORIES) category?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 30;
}

const AUTHOR = { path: 'messages.author', select: 'username avatarUrl role' };

@Injectable()
export class SupportService {
  constructor(
    @InjectModel(SupportTicket.name) private readonly tickets: Model<SupportTicketDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** Tell the ticket owner and/or the super admin that a request changed. */
  private async push(ticketId: unknown, owner: unknown, to: { user?: boolean; staff?: boolean }) {
    const payload = { ticketId: String(ticketId) };
    try {
      if (to.user) this.realtime.emitToUser(String(owner), SUPPORT_UPDATED, payload);
      if (to.staff) {
        const staff = await this.users.find({ role: Role.SUPER_ADMIN }).select('_id').lean();
        for (const s of staff) this.realtime.emitToUser(String(s._id), SUPPORT_UPDATED, payload);
      }
    } catch {
      /* live updates are best effort; pages also refresh on their own */
    }
  }

  // ---- user side ----

  async create(user: JwtUser, dto: CreateTicketDto) {
    const open = await this.tickets.countDocuments({ user: user.sub, status: { $in: ['open', 'answered'] } });
    if (open >= MAX_OPEN_PER_USER) {
      throw new ConflictException(`You already have ${open} open requests. Please wait for a reply or close one first.`);
    }
    const t = await this.tickets.create({
      user: user.sub,
      subject: dto.subject,
      category: dto.category,
      messages: [{ author: new Types.ObjectId(user.sub), staff: false, body: dto.message }],
    });
    void this.push(t._id, user.sub, { staff: true });
    return this.forUser(user, String(t._id));
  }

  async mine(user: JwtUser) {
    const items = await this.tickets
      .find({ user: user.sub })
      .sort({ updatedAt: -1 })
      .select('subject category status unreadForUser createdAt updatedAt messages')
      .slice('messages', -1)
      .lean();
    return items.map(({ messages, ...t }) => ({ ...t, lastMessage: messages?.[0] ? { body: messages[0].body.slice(0, 160), staff: messages[0].staff } : null }));
  }

  async unreadForUser(user: JwtUser) {
    return { count: await this.tickets.countDocuments({ user: user.sub, unreadForUser: true }) };
  }

  async forUser(user: JwtUser, id: string) {
    const t = await this.tickets.findById(id).populate(AUTHOR).lean();
    if (!t || String(t.user) !== user.sub) throw new NotFoundException('Request not found');
    if (t.unreadForUser) await this.tickets.updateOne({ _id: id }, { $set: { unreadForUser: false } });
    return { ...t, unreadForUser: false };
  }

  async userReply(user: JwtUser, id: string, dto: ReplyDto) {
    const t = await this.tickets.findById(id).select('user status');
    if (!t || String(t.user) !== user.sub) throw new NotFoundException('Request not found');
    if (t.status === 'closed') throw new ConflictException('This request is closed. Please open a new one.');
    await this.tickets.updateOne(
      { _id: id },
      {
        $push: { messages: { author: new Types.ObjectId(user.sub), staff: false, body: dto.message } },
        $set: { status: 'open', lastUserMessageAt: new Date(), unreadForStaff: true },
      },
    );
    void this.push(id, user.sub, { user: true, staff: true });
    return this.forUser(user, id);
  }

  async userClose(user: JwtUser, id: string) {
    const t = await this.tickets.findOneAndUpdate(
      { _id: id, user: user.sub },
      { $set: { status: 'resolved', unreadForStaff: false } },
      { returnDocument: 'after' },
    );
    if (!t) throw new NotFoundException('Request not found');
    void this.push(id, user.sub, { user: true, staff: true });
    return this.forUser(user, id);
  }

  // ---- support team (super admin) ----

  async list(q: AdminListQuery) {
    const filter: Record<string, unknown> = {};
    const status = q.status ?? 'open';
    if (status !== 'all') filter.status = status;
    if (q.category) filter.category = q.category;
    if (q.search) filter.subject = { $regex: escapeRegex(q.search), $options: 'i' };
    const page = q.page ?? 1;
    const limit = q.limit ?? 30;
    const [items, total, counts] = await Promise.all([
      this.tickets
        .find(filter)
        .sort({ unreadForStaff: -1, updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select('user subject category status unreadForStaff createdAt updatedAt lastUserMessageAt messages')
        .slice('messages', -1)
        .populate({ path: 'user', select: 'username email avatarUrl role' })
        .lean(),
      this.tickets.countDocuments(filter),
      this.counts(),
    ]);
    return {
      items: items.map(({ messages, ...t }) => ({
        ...t,
        lastMessage: messages?.[0] ? { body: messages[0].body.slice(0, 160), staff: messages[0].staff } : null,
      })),
      total,
      page,
      limit,
      counts,
    };
  }

  async counts() {
    const rows = await this.tickets.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(SUPPORT_STATUSES.map((s) => [s, 0])) as Record<SupportStatus, number>;
    for (const r of rows) by[r._id as SupportStatus] = r.n;
    const unread = await this.tickets.countDocuments({ unreadForStaff: true, status: { $ne: 'closed' } });
    return { ...by, unread, all: Object.values(by).reduce((a, b) => a + b, 0) };
  }

  async getForStaff(id: string) {
    const t = await this.tickets
      .findById(id)
      .populate(AUTHOR)
      .populate({ path: 'user', select: 'username email avatarUrl role status createdAt' })
      .lean();
    if (!t) throw new NotFoundException('Request not found');
    if (t.unreadForStaff) await this.tickets.updateOne({ _id: id }, { $set: { unreadForStaff: false } });
    return { ...t, unreadForStaff: false };
  }

  async staffReply(actor: JwtUser, id: string, dto: StaffReplyDto) {
    const status = dto.status ?? 'answered';
    const t = await this.tickets.findByIdAndUpdate(
      id,
      {
        $push: { messages: { author: new Types.ObjectId(actor.sub), staff: true, body: dto.message } },
        $set: { status, lastStaffMessageAt: new Date(), unreadForUser: true, unreadForStaff: false },
      },
      { returnDocument: 'after' },
    );
    if (!t) throw new NotFoundException('Request not found');
    await this.notifications
      .notify({
        user: t.user,
        type: NotificationType.SYSTEM,
        title: 'Support replied to your request',
        body: `“${t.subject}”: ${dto.message.slice(0, 140)}`,
        link: `/app/support/${String(t._id)}`,
        email: true,
      })
      .catch(() => undefined);
    void this.push(t._id, t.user, { user: true, staff: true });
    await this.audit.log({ actor, action: 'support.replied', targetType: 'support_ticket', targetId: t._id, metadata: { subject: t.subject, status } });
    return this.getForStaff(id);
  }

  async setStatus(actor: JwtUser, id: string, status: SupportStatus) {
    const t = await this.tickets.findByIdAndUpdate(id, { $set: { status, unreadForStaff: false } }, { returnDocument: 'after' });
    if (!t) throw new NotFoundException('Request not found');
    void this.push(t._id, t.user, { user: true, staff: true });
    await this.audit.log({ actor, action: `support.${status}`, targetType: 'support_ticket', targetId: t._id, metadata: { subject: t.subject } });
    return this.getForStaff(id);
  }
}

@ApiTags('support')
@ApiBearerAuth()
@Controller({ path: 'support', version: '1' })
export class SupportController {
  constructor(private readonly service: SupportService) {}

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('tickets')
  create(@CurrentUser() u: JwtUser, @Body() dto: CreateTicketDto) {
    this.noStaff(u);
    return this.service.create(u, dto);
  }

  @Get('tickets') mine(@CurrentUser() u: JwtUser) { return this.service.mine(u); }
  @Get('tickets/unread') unread(@CurrentUser() u: JwtUser) { return this.service.unreadForUser(u); }
  @Get('tickets/:id') one(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.forUser(u, id); }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('tickets/:id/messages')
  reply(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReplyDto) {
    return this.service.userReply(u, id, dto);
  }

  @Post('tickets/:id/resolve')
  resolve(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.service.userClose(u, id);
  }

  @Roles(Role.SUPER_ADMIN) @Get('admin/tickets') list(@Query() q: AdminListQuery) { return this.service.list(q); }
  @Roles(Role.SUPER_ADMIN) @Get('admin/counts') counts() { return this.service.counts(); }
  @Roles(Role.SUPER_ADMIN) @Get('admin/tickets/:id') get(@Param('id', ParseObjectIdPipe) id: string) { return this.service.getForStaff(id); }

  @Roles(Role.SUPER_ADMIN)
  @Post('admin/tickets/:id/messages')
  staffReply(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: StaffReplyDto) {
    return this.service.staffReply(u, id, dto);
  }

  @Roles(Role.SUPER_ADMIN)
  @Patch('admin/tickets/:id')
  status(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: StatusDto) {
    return this.service.setStatus(u, id, dto.status);
  }

  /** The support inbox is for players and organizers; staff answer tickets, they do not open them. */
  private noStaff(u: JwtUser) {
    if (u.role === Role.SUPER_ADMIN) throw new ForbiddenException('The super admin answers support requests from the Super Admin console.');
  }
}

@Module({
  imports: [MongooseModule.forFeature([{ name: SupportTicket.name, schema: SupportTicketSchema }])],
  controllers: [SupportController],
  providers: [SupportService],
})
export class SupportModule {}
