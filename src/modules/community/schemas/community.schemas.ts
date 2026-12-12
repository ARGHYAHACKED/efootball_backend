import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { PostCategory } from '@kickoff/shared';
import { POST_CATEGORIES } from '../../../common/utils/enums.js';

export type PostDocument = HydratedDocument<Post>;

@Schema({ timestamps: true, collection: 'posts' })
export class Post {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true }) author: Types.ObjectId;
  @Prop({ type: String, enum: POST_CATEGORIES, default: PostCategory.GENERAL, index: true }) category: string;
  @Prop({ required: true, maxlength: 3000 }) content: string;
  @Prop({ type: [String], default: [] }) images: string[];
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Room' }) room?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Match' }) match?: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Tournament' }) tournament?: Types.ObjectId;
  @Prop({ default: 0 }) likesCount: number;
  @Prop({ default: 0 }) commentsCount: number;
  @Prop({ default: false, index: true }) hidden: boolean;
  @Prop() hiddenReason?: string;
  @Prop() editedAt?: Date;
  createdAt: Date;
}
export const PostSchema = SchemaFactory.createForClass(Post);
PostSchema.index({ hidden: 1, createdAt: -1 });

export type CommentDocument = HydratedDocument<Comment>;

@Schema({ timestamps: true, collection: 'comments' })
export class Comment {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Post', required: true }) post: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) author: Types.ObjectId;
  @Prop({ required: true, maxlength: 1000 }) content: string;
  @Prop({ default: false }) hidden: boolean;
  createdAt: Date;
}
export const CommentSchema = SchemaFactory.createForClass(Comment);
CommentSchema.index({ post: 1, createdAt: 1 });

export type LikeDocument = HydratedDocument<Like>;

@Schema({ timestamps: true, collection: 'likes' })
export class Like {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Post', required: true }) post: Types.ObjectId;
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true }) user: Types.ObjectId;
}
export const LikeSchema = SchemaFactory.createForClass(Like);
LikeSchema.index({ post: 1, user: 1 }, { unique: true });
