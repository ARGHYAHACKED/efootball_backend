import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;
const PASSWORD_MSG = 'Password must be 8-72 characters and contain at least one letter and one number';

export class RegisterDto {
  @ApiProperty() @Transform(trim) @IsEmail() @MaxLength(254) email: string;

  @ApiProperty({ example: 'striker_99' })
  @Transform(trim)
  @Matches(/^[a-zA-Z0-9_]{3,20}$/, { message: 'Username must be 3-20 characters: letters, numbers and underscore' })
  username: string;

  @ApiProperty() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MSG }) password: string;

  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(80) fullName?: string;
}

export class LoginDto {
  @ApiProperty({ description: 'Email or username' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(254) identifier: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(72) password: string;
}

export class GoogleAuthDto {
  @ApiProperty({ description: 'Google Identity Services ID token (credential)' }) @IsString() @MinLength(20) idToken: string;
}

export class TokenDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) token: string;
}

export class EmailDto {
  @ApiProperty() @Transform(trim) @IsEmail() email: string;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) token: string;
  @ApiProperty() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MSG }) password: string;
}

export class ChangePasswordDto {
  @ApiPropertyOptional({ description: 'Required unless the account has no password (Google-only)' })
  @IsOptional() @IsString() @MaxLength(72) currentPassword?: string;
  @ApiProperty() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MSG }) newPassword: string;
}
