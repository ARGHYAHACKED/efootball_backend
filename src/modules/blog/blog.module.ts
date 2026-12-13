import {
  Body, ConflictException, Controller, Delete, Get, Injectable, Logger, Module, NotFoundException, OnApplicationBootstrap, Param, Patch, Post,
} from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { Types, type HydratedDocument, type Model } from 'mongoose';
import { Role } from '@kickoff/shared';
import { CurrentUser, Public, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { AuditService } from '../audit/audit.service.js';
import { ORGANIZER_POSTS } from './seed/posts-organizers.js';
import { RANKING_POSTS } from './seed/posts-rankings.js';
import { TIPS_POSTS } from './seed/posts-tips.js';
import { TOURNAMENT_POSTS } from './seed/posts-tournaments.js';

export const BLOG_CATEGORIES = ['Tournaments', 'Rankings', 'Guides', 'Tips & tactics', 'Organizers', 'Community'] as const;
export const BLOG_STATUSES = ['draft', 'published'] as const;

@Schema({ _id: false })
class Faq {
  @Prop({ required: true }) q: string;
  @Prop({ required: true }) a: string;
}

@Schema({ collection: 'blog_posts', timestamps: true })
export class BlogPost {
  @Prop({ required: true, unique: true }) slug: string;
  @Prop({ required: true }) title: string;
  @Prop({ required: true }) description: string;
  @Prop({ type: [String], default: [] }) keywords: string[];
  @Prop({ required: true, enum: BLOG_CATEGORIES }) category: string;
  @Prop({ required: true }) body: string;
  @Prop({ type: [SchemaFactory.createForClass(Faq)], default: [] }) faq: Faq[];
  @Prop({ required: true, enum: BLOG_STATUSES, default: 'draft', index: true }) status: string;
  @Prop() publishedAt?: Date;
  @Prop({ type: Types.ObjectId, ref: 'User' }) updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
export type BlogPostDocument = HydratedDocument<BlogPost>;
export const BlogPostSchema = SchemaFactory.createForClass(BlogPost);
BlogPostSchema.index({ status: 1, publishedAt: -1 });

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class FaqDto {
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(300) q: string;
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(2000) a: string;
}

class SavePostDto {
  @Transform(trimmed) @IsString() @MinLength(5) @MaxLength(140) title: string;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'Slug may only contain lowercase letters, numbers and single dashes' })
  @MaxLength(120) slug: string;
  @Transform(trimmed) @IsString() @MinLength(50) @MaxLength(200) description: string;
  @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(80, { each: true }) keywords: string[];
  @IsIn(BLOG_CATEGORIES) category: string;
  @IsString() @MinLength(100) @MaxLength(60_000) body: string;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => FaqDto) faq?: FaqDto[];
  @IsIn(BLOG_STATUSES) status: string;
}
class UpdatePostDto extends SavePostDto {}

const LIST_FIELDS = 'slug title description keywords category status publishedAt updatedAt createdAt';

@Injectable()
export class BlogService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BlogService.name);

  constructor(
    @InjectModel(BlogPost.name) private readonly posts: Model<BlogPostDocument>,
    private readonly audit: AuditService,
  ) {}

  /** First run: load the launch articles so the blog is never empty. Never overwrites existing posts. */
  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      if (await this.posts.estimatedDocumentCount()) return;
      const seed = [...TOURNAMENT_POSTS, ...RANKING_POSTS, ...TIPS_POSTS, ...ORGANIZER_POSTS];
      await this.posts.insertMany(
        seed.map((p) => ({ ...p, faq: p.faq ?? [], status: 'published', publishedAt: new Date(`${p.date}T06:00:00Z`) })),
        { ordered: false },
      );
      this.logger.log(`Loaded ${seed.length} launch blog posts`);
    } catch (err) {
      this.logger.warn(`Blog seed skipped: ${(err as Error).message}`);
    }
  }

  listPublished() {
    return this.posts.find({ status: 'published' }).select(LIST_FIELDS).sort({ publishedAt: -1 }).lean();
  }

  async getPublished(slug: string) {
    const p = await this.posts.findOne({ slug, status: 'published' }).select('-updatedBy').lean();
    if (!p) throw new NotFoundException('Post not found');
    return p;
  }

  listAll() {
    return this.posts.find().select(LIST_FIELDS).sort({ updatedAt: -1 }).lean();
  }

  async get(id: string) {
    const p = await this.posts.findById(id).lean();
    if (!p) throw new NotFoundException('Post not found');
    return p;
  }

  private async assertSlugFree(slug: string, exceptId?: string) {
    const clash = await this.posts.exists({ slug, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
    if (clash) throw new ConflictException('Another post already uses this URL slug');
  }

  private clean(dto: SavePostDto) {
    return {
      ...dto,
      keywords: [...new Set(dto.keywords.map((k) => k.trim()).filter(Boolean))],
      faq: dto.faq ?? [],
      body: dto.body.replace(/\r\n/g, '\n').trim(),
    };
  }

  async create(actor: JwtUser, dto: SavePostDto) {
    await this.assertSlugFree(dto.slug);
    const post = await this.posts.create({
      ...this.clean(dto),
      publishedAt: dto.status === 'published' ? new Date() : undefined,
      updatedBy: new Types.ObjectId(actor.sub),
    });
    await this.audit.log({ actor, action: 'blog.created', targetType: 'blog_post', targetId: post._id, metadata: { slug: post.slug, status: post.status } });
    return post.toObject();
  }

  async update(id: string, actor: JwtUser, dto: UpdatePostDto) {
    const post = await this.posts.findById(id);
    if (!post) throw new NotFoundException('Post not found');
    await this.assertSlugFree(dto.slug, id);
    const wasPublished = post.status === 'published';
    Object.assign(post, this.clean(dto), { updatedBy: new Types.ObjectId(actor.sub) });
    if (dto.status === 'published' && !post.publishedAt) post.publishedAt = new Date();
    await post.save();
    const action = !wasPublished && dto.status === 'published' ? 'blog.published' : wasPublished && dto.status === 'draft' ? 'blog.unpublished' : 'blog.updated';
    await this.audit.log({ actor, action, targetType: 'blog_post', targetId: post._id, metadata: { slug: post.slug } });
    return post.toObject();
  }

  async remove(id: string, actor: JwtUser) {
    const post = await this.posts.findByIdAndDelete(id);
    if (!post) throw new NotFoundException('Post not found');
    await this.audit.log({ actor, action: 'blog.deleted', targetType: 'blog_post', targetId: post._id, metadata: { slug: post.slug, title: post.title }, severity: 'warning' });
    return { ok: true };
  }
}

@ApiTags('blog')
@Controller({ path: 'blog', version: '1' })
export class BlogController {
  constructor(private readonly service: BlogService) {}

  @Public() @Get('posts') list() { return this.service.listPublished(); }
  @Public() @Get('posts/:slug') one(@Param('slug') slug: string) { return this.service.getPublished(slug.toLowerCase().slice(0, 120)); }

  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Get('admin/posts') all() { return this.service.listAll(); }
  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Get('admin/posts/:id') get(@Param('id', ParseObjectIdPipe) id: string) { return this.service.get(id); }
  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Post('admin/posts') create(@CurrentUser() u: JwtUser, @Body() dto: SavePostDto) { return this.service.create(u, dto); }
  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Patch('admin/posts/:id')
  update(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdatePostDto) { return this.service.update(id, u, dto); }
  @ApiBearerAuth() @Roles(Role.SUPER_ADMIN) @Delete('admin/posts/:id')
  remove(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) { return this.service.remove(id, u); }
}

@Module({
  imports: [MongooseModule.forFeature([{ name: BlogPost.name, schema: BlogPostSchema }])],
  controllers: [BlogController],
  providers: [BlogService],
})
export class BlogModule {}
