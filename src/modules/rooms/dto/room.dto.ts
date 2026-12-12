import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsMongoId, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { GAMING_PLATFORMS } from '@kickoff/shared';
import { MATCH_TYPES, ROOM_STATUSES, ROOM_VISIBILITIES } from '../../../common/utils/enums.js';
import { PaginationQuery } from '../../../common/utils/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateRoomDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(3) @MaxLength(80) title: string;
  @ApiProperty({ enum: MATCH_TYPES }) @IsIn(MATCH_TYPES) matchType: string;
  @ApiProperty({ enum: GAMING_PLATFORMS }) @IsIn(GAMING_PLATFORMS) platform: string;
  @ApiPropertyOptional({ description: 'eFootball in-game room ID' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomId?: string;
  @ApiPropertyOptional({ description: 'eFootball in-game room password' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomPassword?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiProperty({ enum: ROOM_VISIBILITIES }) @IsIn(ROOM_VISIBILITIES) visibility: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) requirements?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(3000) minElo?: number;
}

export class UpdateRoomDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(80) title?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) gameRoomPassword?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(200) requirements?: string;
}

export class RoomListQuery extends PaginationQuery {
  @IsOptional() @IsIn(ROOM_STATUSES) status?: string;
  @IsOptional() @IsIn(GAMING_PLATFORMS) platform?: string;
  @IsOptional() @IsIn(MATCH_TYPES) matchType?: string;
}

export class JoinRoomDto {
  @ApiPropertyOptional({ description: 'Invite code for private rooms' }) @IsOptional() @IsString() @MaxLength(40) code?: string;
}

export class InviteDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(20) @IsMongoId({ each: true }) userIds: string[];
}
