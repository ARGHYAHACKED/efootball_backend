import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min } from 'class-validator';
import { GAMING_PLATFORMS, INDIAN_STATES } from '@kickoff/shared';
import { PaginationQuery } from '../../../common/utils/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UpdateProfileDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim)
  @Matches(/^[a-zA-Z0-9_]{3,20}$/, { message: 'Username must be 3-20 characters: letters, numbers and underscore' })
  username?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(80) fullName?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ require_tld: false }) @MaxLength(500) avatarUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ require_tld: false }) @MaxLength(500) coverUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) country?: string;
  @ApiPropertyOptional({ enum: INDIAN_STATES }) @IsOptional() @IsIn(INDIAN_STATES as readonly string[]) state?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(60) city?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[6-9]\d{9}$/, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @ApiPropertyOptional({ enum: GAMING_PLATFORMS }) @IsOptional() @IsIn(GAMING_PLATFORMS) platform?: string;
  @ApiPropertyOptional({ example: 'ABCD-123-456-789' }) @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^[A-Z]{4}-\d{3}-\d{3}-\d{3}$/, { message: 'eFootball ID must look like ABCD-123-456-789' })
  efootballId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) bio?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(40) experienceYears?: number;
}

export class PlayersQuery extends PaginationQuery {
  @ApiPropertyOptional() @IsOptional() @IsIn(INDIAN_STATES as readonly string[]) state?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(GAMING_PLATFORMS) platform?: string;
  @ApiPropertyOptional({ enum: ['elo', 'newest', 'wins'] }) @IsOptional() @IsIn(['elo', 'newest', 'wins']) sort?: string;
}
