import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Model, PipelineStage } from 'mongoose';
import type { Paginated } from '@kickoff/shared';

export class PaginationQuery {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function paginate<T>(
  model: Model<any>,
  filter: Record<string, unknown>,
  { page = 1, limit = 20 }: { page?: number; limit?: number },
  opts: { sort?: Record<string, 1 | -1>; populate?: any; select?: string } = {},
): Promise<Paginated<T>> {
  const query = model
    .find(filter)
    .sort(opts.sort ?? { createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);
  if (opts.populate) query.populate(opts.populate);
  if (opts.select) query.select(opts.select);
  const [items, total] = await Promise.all([query.lean(), model.countDocuments(filter)]);
  return { items: items as T[], total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

export async function paginateAggregate<T>(
  model: Model<any>,
  pipeline: PipelineStage[],
  { page = 1, limit = 20 }: { page?: number; limit?: number },
): Promise<Paginated<T>> {
  const [res] = await model.aggregate([
    ...pipeline,
    {
      $facet: {
        items: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'n' }],
      },
    },
  ]);
  const total = res?.total?.[0]?.n ?? 0;
  return { items: res?.items ?? [], total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}
