import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsMongoId, IsOptional, IsString, IsUrl, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from 'class-validator';
import { GAMING_PLATFORMS, INDIAN_STATES } from '@kickoff/shared';
import { TOURNAMENT_FORMATS, TOURNAMENT_STATUSES } from '../../../common/utils/enums.js';
import { PaginationQuery } from '../../../common/utils/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PrizeSplitDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(64) placement: number;
  @ApiProperty({ description: 'Amount in paise' }) @Type(() => Number) @IsInt() @Min(0) amount: number;
}

export class CreateTournamentDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(4) @MaxLength(120) name: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ require_tld: false }) bannerUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) gameVersion?: string;
  @ApiProperty({ enum: GAMING_PLATFORMS }) @IsIn(GAMING_PLATFORMS) platform: string;
  @ApiProperty({ enum: TOURNAMENT_FORMATS }) @IsIn(TOURNAMENT_FORMATS) format: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(2) @Max(512) maxParticipants: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(8) groupSize?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(4) advancePerGroup?: number;
  @ApiProperty() @IsDateString() registrationStart: string;
  @ApiProperty() @IsDateString() registrationDeadline: string;
  @ApiProperty() @IsDateString() startDate: string;
  @ApiProperty({ description: 'Entry fee in paise (0 = free)' }) @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000) entryFee: number;
  @ApiProperty({ description: 'Prize pool in paise' }) @Type(() => Number) @IsInt() @Min(0) @Max(1_000_000_000) prizePool: number;
  @ApiPropertyOptional({ type: [PrizeSplitDto] }) @IsOptional() @IsArray() @ArrayMaxSize(16) @ValidateNested({ each: true }) @Type(() => PrizeSplitDto) prizeSplits?: PrizeSplitDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) rules?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) eligibility?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(3000) minElo?: number;
  @ApiPropertyOptional() @IsOptional() @IsIn(INDIAN_STATES as readonly string[]) stateRestriction?: string;
}

export class UpdateTournamentDto extends PartialType(CreateTournamentDto) {}

export class TournamentListQuery extends PaginationQuery {
  @IsOptional() @IsIn(TOURNAMENT_STATUSES) status?: string;
  @IsOptional() @IsIn(GAMING_PLATFORMS) platform?: string;
  @IsOptional() @IsIn(TOURNAMENT_FORMATS) format?: string;
  @IsOptional() @IsIn(['free', 'paid']) fee?: string;
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() featured?: boolean;
}

export class ReviewDto {
  @ApiProperty({ enum: ['approve', 'reject'] }) @IsIn(['approve', 'reject']) action: 'approve' | 'reject';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

export class ReasonDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}

export class ScheduleMatchDto {
  @ApiProperty() @IsDateString() scheduledAt: string;
}

export class ManagersDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(10) @IsMongoId({ each: true }) userIds: string[];
}
