import {
  Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsMongoId, IsOptional, IsString, IsUrl, MaxLength, MinLength } from 'class-validator';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { AccountStatus, AdminPermission, NotificationType, ROLE_RANK, Role } from '@kickoff/shared';
import { Comment, Like, Post as PostEntity, type CommentDocument, type LikeDocument, type PostDocument } from './schemas/community.schemas.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Follow, type FollowDocument } from '../friends/schemas/friendship.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, OptionalAuth, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { escapeRegex, paginate, PaginationQuery } from '../../common/utils/pagination.js';
import { POST_CATEGORIES } from '../../common/utils/enums.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class CreatePostDto {
  @IsIn(POST_CATEGORIES) category: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(3000) content: string;
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsUrl({ require_tld: false }, { each: true }) images?: string[];
  @IsOptional() @IsMongoId() room?: string;
  @IsOptional() @IsMongoId() match?: string;
  @IsOptional() @IsMongoId() tournament?: string;
}
class UpdatePostDto {
  @IsOptional() @IsIn(POST_CATEGORIES) category?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(3000) content?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsUrl({ require_tld: false }, { each: true }) images?: string[];
}
class CommentDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(1000) content: string;
}
class FeedQuery extends PaginationQuery {
  @IsOptional() @IsIn(POST_CATEGORIES) category?: string;
  @IsOptional() @IsIn(['all', 'following', 'mine']) scope?: string;
  @IsOptional() @IsString() @MaxLength(20) author?: string;
}
class ModerateDto {
  @IsBoolean() hidden: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
class ModerationQuery extends PaginationQuery {
  @IsOptional() @Transform(({ value }) => value === 'true') @IsBoolean() hidden?: boolean;
}

const AUTHOR_POPULATE = { path: 'author', select: 'username role' };

@Injectable()
export class CommunityService {
  constructor(
    @InjectModel(PostEntity.name) private readonly posts: Model<PostDocument>,
    @InjectModel(Comment.name) private readonly comments: Model<CommentDocument>,
    @InjectModel(Like.name) private readonly likes: Model<LikeDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Follow.name) private readonly follows: Model<FollowDocument>,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  private isModerator(u?: JwtUser) {
    return Boolean(u && (u.role === Role.SUPER_ADMIN || (u.role === Role.ADMIN && u.permissions.includes(AdminPermission.MODERATION))));
  }

  /** Attach author avatars and the viewer's like state. */
  private async decorate(items: any[], viewer?: JwtUser) {
    const authorIds = items.map((p) => p.author?._id ?? p.author);
    const [profiles, liked] = await Promise.all([
      this.profiles.find({ user: { $in: authorIds } }).select('user avatarUrl fullName elo').lean(),
      viewer ? this.likes.find({ user: viewer.sub, post: { $in: items.map((p) => p._id) } }).distinct('post') : Promise.resolve([]),
    ]);
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    const likedSet = new Set(liked.map(String));
    return items.map((p) => ({
      ...p,
      authorProfile: byUser.get(String(p.author?._id ?? p.author)),
      likedByMe: likedSet.has(String(p._id)),
      isMine: viewer ? String(p.author?._id ?? p.author) === viewer.sub : false,
    }));
  }

  async feed(q: FeedQuery, viewer?: JwtUser) {
    const filter: Record<string, unknown> = { hidden: false };
    if (q.category) filter.category = q.category;
    if (q.search) filter.content = { $regex: escapeRegex(q.search), $options: 'i' };
    if (q.author) {
      const u = await this.users.findOne({ usernameLower: q.author.toLowerCase() }).select('_id').lean();
      filter.author = u?._id ?? new Types.ObjectId();
    }
    if (viewer && q.scope === 'following') {
      const following = await this.follows.find({ follower: viewer.sub }).distinct('following');
      filter.author = { $in: [...following, new Types.ObjectId(viewer.sub)] };
    }
    if (viewer && q.scope === 'mine') filter.author = new Types.ObjectId(viewer.sub);
    const banned = await this.users.find({ status: { $ne: AccountStatus.ACTIVE } }).distinct('_id');
    if (banned.length && !filter.author) filter.author = { $nin: banned };
    const page = await paginate<any>(this.posts, filter, q, {
      populate: [AUTHOR_POPULATE, { path: 'tournament', select: 'name slug' }, { path: 'room', select: 'title status' }],
    });
    return { ...page, items: await this.decorate(page.items, viewer) };
  }

  async get(id: string, viewer?: JwtUser) {
    const post = await this.posts.findById(id).populate([AUTHOR_POPULATE, { path: 'tournament', select: 'name slug' }, { path: 'room', select: 'title status' }]).lean();
    if (!post || (post.hidden && !this.isModerator(viewer) && String((post.author as any)._id) !== viewer?.sub)) throw new NotFoundException('Post not found');
    const [decorated] = await this.decorate([post], viewer);
    return decorated;
  }

  async create(user: JwtUser, dto: CreatePostDto) {
    const post = await this.posts.create({ ...dto, author: user.sub });
    return this.get(String(post._id), user);
  }

  private async owned(id: string, user: JwtUser) {
    const post = await this.posts.findById(id);
    if (!post) throw new NotFoundException('Post not found');
    if (String(post.author) !== user.sub && !this.isModerator(user)) throw new ForbiddenException('You can only change your own posts');
    return post;
  }

  async update(id: string, user: JwtUser, dto: UpdatePostDto) {
    const post = await this.owned(id, user);
    if (String(post.author) !== user.sub) throw new ForbiddenException('You can only edit your own posts');
    Object.assign(post, dto, { editedAt: new Date() });
    await post.save();
    return this.get(id, user);
  }

  async remove(id: string, user: JwtUser) {
    const post = await this.owned(id, user);
    await Promise.all([post.deleteOne(), this.comments.deleteMany({ post: post._id }), this.likes.deleteMany({ post: post._id })]);
    if (String(post.author) !== user.sub) {
      await this.audit.log({ actor: user, action: 'post.deleted_by_moderator', targetType: 'post', targetId: post._id });
    }
    return { ok: true };
  }

  async like(id: string, user: JwtUser) {
    const post = await this.posts.findOne({ _id: id, hidden: false });
    if (!post) throw new NotFoundException('Post not found');
    try {
      await this.likes.create({ post: post._id, user: user.sub });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('Already liked');
      throw err;
    }
    const updated = await this.posts.findByIdAndUpdate(post._id, { $inc: { likesCount: 1 } }, { returnDocument: 'after' }).lean();
    if (String(post.author) !== user.sub) {
      await this.notifications.notify({
        user: post.author, type: NotificationType.POST_LIKE, actor: user.sub, title: `${user.username} liked your post`, link: `/app/community?post=${post._id}`,
      });
    }
    return { likesCount: updated?.likesCount ?? 0, likedByMe: true };
  }

  async unlike(id: string, user: JwtUser) {
    const res = await this.likes.deleteOne({ post: id, user: user.sub });
    if (!res.deletedCount) throw new NotFoundException('Not liked');
    const updated = await this.posts.findOneAndUpdate({ _id: id, likesCount: { $gt: 0 } }, { $inc: { likesCount: -1 } }, { returnDocument: 'after' }).lean();
    return { likesCount: updated?.likesCount ?? 0, likedByMe: false };
  }

  async listComments(postId: string, q: PaginationQuery, viewer?: JwtUser) {
    const filter: Record<string, unknown> = { post: new Types.ObjectId(postId) };
    if (!this.isModerator(viewer)) filter.hidden = false;
    const page = await paginate<any>(this.comments, filter, q, { sort: { createdAt: 1 }, populate: AUTHOR_POPULATE });
    const profiles = await this.profiles.find({ user: { $in: page.items.map((c) => c.author?._id) } }).select('user avatarUrl').lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p.avatarUrl]));
    return { ...page, items: page.items.map((c) => ({ ...c, avatarUrl: byUser.get(String(c.author?._id)), isMine: viewer ? String(c.author?._id) === viewer.sub : false })) };
  }

  async comment(postId: string, user: JwtUser, content: string) {
    const post = await this.posts.findOne({ _id: postId, hidden: false });
    if (!post) throw new NotFoundException('Post not found');
    const c = await this.comments.create({ post: post._id, author: user.sub, content });
    await this.posts.updateOne({ _id: post._id }, { $inc: { commentsCount: 1 } });
    if (String(post.author) !== user.sub) {
      await this.notifications.notify({
        user: post.author, type: NotificationType.POST_COMMENT, actor: user.sub, title: `${user.username} commented on your post`,
        body: content.slice(0, 140), link: `/app/community?post=${post._id}`,
      });
    }
    return (await c.populate(AUTHOR_POPULATE)).toObject();
  }

  async deleteComment(id: string, user: JwtUser) {
    const c = await this.comments.findById(id);
    if (!c) throw new NotFoundException('Comment not found');
    if (String(c.author) !== user.sub && !this.isModerator(user)) throw new ForbiddenException();
    await c.deleteOne();
    await this.posts.updateOne({ _id: c.post, commentsCount: { $gt: 0 } }, { $inc: { commentsCount: -1 } });
    return { ok: true };
  }

  async moderate(id: string, user: JwtUser, dto: ModerateDto) {
    const post = await this.posts.findByIdAndUpdate(id, { $set: { hidden: dto.hidden, hiddenReason: dto.reason } }, { returnDocument: 'after' }).lean();
    if (!post) throw new NotFoundException('Post not found');
    await this.audit.log({ actor: user, action: dto.hidden ? 'post.hidden' : 'post.restored', targetType: 'post', targetId: post._id, metadata: { reason: dto.reason } });
    if (dto.hidden) {
      await this.notifications.notify({ user: post.author, type: NotificationType.SYSTEM, title: 'One of your posts was hidden by a moderator', body: dto.reason });
    }
    return post;
  }

  moderationList(q: ModerationQuery) {
    const filter: Record<string, unknown> = {};
    if (q.hidden !== undefined) filter.hidden = q.hidden;
    if (q.search) filter.content = { $regex: escapeRegex(q.search), $options: 'i' };
    return paginate(this.posts, filter, q, { populate: AUTHOR_POPULATE });
  }
}

@ApiTags('community')
@Controller({ path: 'community', version: '1' })
export class CommunityController {
  constructor(private readonly service: CommunityService) {}

  @OptionalAuth() @Get('posts') feed(@Query() q: FeedQuery, @CurrentUser() u?: JwtUser) { return this.service.feed(q, u); }
  @ApiBearerAuth() @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.MODERATION) @Get('moderation/posts')
  moderation(@Query() q: ModerationQuery) { return this.service.moderationList(q); }
  @OptionalAuth() @Get('posts/:id') get(@Param('id', ParseObjectIdPipe) id: string, @CurrentUser() u?: JwtUser) { return this.service.get(id, u); }
  @ApiBearerAuth() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post('posts')
  create(@CurrentUser() u: JwtUser, @Body() dto: CreatePostDto) { return this.service.create(u, dto); }
  @ApiBearerAuth() @Patch('posts/:id') update(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdatePostDto) { return this.service.update(id, u, dto); }
  @ApiBearerAuth() @Delete('posts/:id') remove(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.remove(id, u); }
  @ApiBearerAuth() @Post('posts/:id/like') like(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.like(id, u); }
  @ApiBearerAuth() @Delete('posts/:id/like') unlike(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.unlike(id, u); }
  @OptionalAuth() @Get('posts/:id/comments') comments(@Param('id', ParseObjectIdPipe) id: string, @Query() q: PaginationQuery, @CurrentUser() u?: JwtUser) { return this.service.listComments(id, q, u); }
  @ApiBearerAuth() @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Post('posts/:id/comments')
  comment(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: CommentDto) { return this.service.comment(id, u, dto.content); }
  @ApiBearerAuth() @Delete('comments/:id') deleteComment(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.deleteComment(id, u); }
  @ApiBearerAuth() @Roles(Role.ADMIN) @RequirePermissions(AdminPermission.MODERATION) @Post('posts/:id/moderate')
  moderate(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ModerateDto) { return this.service.moderate(id, u, dto); }
}

@Module({ controllers: [CommunityController], providers: [CommunityService], exports: [CommunityService] })
export class CommunityModule {}

// Helper used by reports to look up content owners.
export const isStaffRole = (role: Role) => ROLE_RANK[role] >= ROLE_RANK[Role.ADMIN];
