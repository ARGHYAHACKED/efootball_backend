import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class SubmitResultDto {
  @ApiProperty({ description: 'Goals for side A (room owner side / bracket top)' })
  @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreA: number;

  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreB: number;

  @ApiPropertyOptional({ description: 'Required for drawn knockout matches: 0 = side A, 1 = side B' })
  @IsOptional() @Type(() => Number) @IsIn([0, 1]) penaltyWinnerSide?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class VerifiedResultDto extends SubmitResultDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class DisputeDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}

export class ResolveDisputeDto {
  @ApiProperty({ enum: ['confirm', 'reject'] }) @IsIn(['confirm', 'reject']) action: 'confirm' | 'reject';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreA?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(99) scoreB?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsIn([0, 1]) penaltyWinnerSide?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
