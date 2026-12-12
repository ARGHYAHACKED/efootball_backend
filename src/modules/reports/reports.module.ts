import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AdminPermission, ReportStatus, ReportTarget, Role } from '@kickoff/shared';
import { Report, type ReportDocument } from './schemas/report.schema.js';
import { Comment, Post as PostEntity, type CommentDocument, type PostDocument } from '../community/schemas/community.schemas.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { REPORT_STATUSES, REPORT_TARGETS } from '../../common/utils/enums.js';

export const REPORT_REASONS = ['spam', 'harassment', 'cheating', 'fake_result', 'inappropriate', 'impersonation', 'other'] as const;

class CreateReportDto {
  @IsIn(REPORT_TARGETS) targetType: string;
  @IsMongoId() targetId: string;
  @IsIn(REPORT_REASONS) reason: string;
  @IsOptional() @IsString() @MaxLength(1000) details?: string;
}
class ReviewReportDto {
  @IsIn(['actioned', 'dismissed']) status: 'actioned' | 'dismissed';
  @IsString() @MinLength(3) @MaxLength(500) actionTaken: string;
}
class ReportQuery extends PaginationQuery {
  @IsOptional() @IsIn(REPORT_STATUSES) status?: string;
  @IsOptional() @IsIn(REPORT_TARGETS) targetType?: string;
}

@Injectable()
export class ReportsService {
  constructor(
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
    @InjectModel(PostEntity.name) private readonly posts: Model<PostDocument>,
    @InjectModel(Comment.name) private readonly comments: Model<CommentDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly audit: AuditService,
  ) {}

  async create(user: JwtUser, dto: CreateReportDto) {
    let targetUser: Types.ObjectId | undefined;
    if (dto.targetType === ReportTarget.USER) {
      if (dto.targetId === user.sub) throw new BadRequestException('You cannot report yourself');
      const u = await this.users.exists({ _id: dto.targetId });
      if (!u) throw new NotFoundException('User not found');
      targetUser = new Types.ObjectId(dto.targetId);
    } else if (dto.targetType === ReportTarget.POST) {
      const p = await this.posts.findById(dto.targetId).select('author').lean();
      if (!p) throw new NotFoundException('Post not found');
      targetUser = p.author;
    } else {
      const c = await this.comments.findById(dto.targetId).select('author').lean();
      if (!c) throw new NotFoundException('Comment not found');
      targetUser = c.author;
    }
    try {
      const r = await this.reports.create({ ...dto, reporter: user.sub, targetUser });
      return { ok: true, id: String(r._id) };
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('You have already reported this');
      throw err;
    }
  }

  async list(q: ReportQuery) {
    const filter: Record<string, unknown> = { status: q.status ?? ReportStatus.OPEN };
    if (q.targetType) filter.targetType = q.targetType;
    const page = await paginate<any>(this.reports, filter, q, { populate: [{ path: 'reporter targetUser reviewedBy', select: 'username status' }] });
    // Attach a preview of reported content.
    const postIds = page.items.filter((r) => r.targetType === ReportTarget.POST).map((r) => r.targetId);
    const commentIds = page.items.filter((r) => r.targetType === ReportTarget.COMMENT).map((r) => r.targetId);
    const [posts, comments] = await Promise.all([
      this.posts.find({ _id: { $in: postIds } }).select('content hidden images').lean(),
      this.comments.find({ _id: { $in: commentIds } }).select('content hidden post').lean(),
    ]);
    const byId = new Map<string, any>([...posts, ...comments].map((d) => [String(d._id), d]));
    return { ...page, items: page.items.map((r) => ({ ...r, target: byId.get(String(r.targetId)) ?? null })) };
  }

  async review(id: string, admin: JwtUser, dto: ReviewReportDto) {
    const r = await this.reports.findOneAndUpdate(
      { _id: id, status: ReportStatus.OPEN },
      { $set: { status: dto.status, actionTaken: dto.actionTaken, reviewedBy: admin.sub, reviewedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!r) throw new ConflictException('Report not found or already reviewed');
    // Close duplicate open reports on the same target with the same outcome.
    await this.reports.updateMany(
      { targetType: r.targetType, targetId: r.targetId, status: ReportStatus.OPEN },
      { $set: { status: dto.status, actionTaken: `${dto.actionTaken} (bulk)`, reviewedBy: admin.sub, reviewedAt: new Date() } },
    );
    await this.audit.log({ actor: admin, action: `report.${dto.status}`, targetType: r.targetType, targetId: r.targetId, metadata: { reportId: id, actionTaken: dto.actionTaken } });
    return r.toObject();
  }

  openCount() {
    return this.reports.countDocuments({ status: ReportStatus.OPEN });
  }
}

@ApiTags('reports')
@ApiBearerAuth()
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  create(@CurrentUser() u: JwtUser, @Body() dto: CreateReportDto) {
    return this.service.create(u, dto);
  }

  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.MODERATION)
  @Get()
  list(@Query() q: ReportQuery) {
    return this.service.list(q);
  }

  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.MODERATION)
  @Post(':id/review')
  review(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewReportDto) {
    return this.service.review(id, u, dto);
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService], exports: [ReportsService] })
export class ReportsModule {}
