import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUrl, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { GAMING_PLATFORMS, HOST_GROUPS } from '@kickoff/shared';
import { PaginationQuery } from '../../../common/utils/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const bool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export const HOST_FILTERS = ['all', 'active', 'inactive', 'room_open', 'room_occupied', 'waiting', 'group_a', 'group_b', 'group_c'] as const;

export class HostListQuery extends PaginationQuery {
  @IsOptional() @IsIn(HOST_FILTERS) filter: (typeof HOST_FILTERS)[number] = 'all';
}

export class HostPageQuery extends PaginationQuery {
  @IsOptional() @Transform(bool) @IsBoolean() unread?: boolean;
  @IsOptional() @IsString() @MaxLength(40) type?: string;
  @IsOptional() @IsString() @MaxLength(40) room?: string;
}

export class HostProfileDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(14) @MaxLength(20) username?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) displayName?: string;
  @IsOptional() @IsString() @MaxLength(500) bio?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /** Empty string removes the picture. */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  @ValidateIf((o) => Boolean(o.avatarUrl)) @IsUrl({ protocols: ['https', 'http'], require_tld: false }, { message: 'Picture must be a web address' })
  avatarUrl?: string;
}

export class HostStatusDto {
  @IsBoolean() active: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) reason?: string;
}

export class HostSettingsDto {
  @IsOptional() @IsIn(HOST_GROUPS) group?: string;
  @IsOptional() @IsBoolean() autoOpenRoom?: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) roomTitle?: string;
  @IsOptional() @IsIn(GAMING_PLATFORMS) platform?: string;
  @IsOptional() @IsString() @MaxLength(500) roomDescription?: string;
  @IsOptional() @IsString() @MaxLength(200) roomRequirements?: string;
}

export class HostRoomUpdateDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(80) title?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomPassword?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(200) requirements?: string;
}

export class ShiftControlDto {
  @IsIn(['pause', 'resume', 'start_group']) action: 'pause' | 'resume' | 'start_group';
  @IsOptional() @IsIn(HOST_GROUPS) group?: string;
}

export class HostScoreDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreA: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreB: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class HostDisputeDto {
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class HostMessageDto {
  @IsString() @MinLength(1) @MaxLength(1000) body: string;
}

