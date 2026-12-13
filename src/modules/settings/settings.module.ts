import { Body, Controller, Get, Global, Module, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { Role } from '@kickoff/shared';
import { SettingsService } from './settings.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, Public, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';

export class UpdateSettingsDto {
  @IsOptional() @IsString() @MaxLength(60) platformName?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsBoolean() paymentsEnabled?: boolean;
  @IsOptional() @IsBoolean() registrationsEnabled?: boolean;
  @IsOptional() @IsBoolean() tournamentApprovalRequired?: boolean;
  @IsOptional() @IsBoolean() maintenanceMode?: boolean;
  @IsOptional() @IsString() @MaxLength(300) maintenanceMessage?: string;
  @IsOptional() @IsInt() @Min(8) @Max(64) eloKFactor?: number;
  @IsOptional() @IsInt() @Min(1) @Max(168) resultConfirmationHours?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10) maxOpenRoomsPerUser?: number;
  @IsOptional() @IsInt() @Min(1) @Max(48) roomOpenHours?: number;
  @IsOptional() @IsEmail() supportEmail?: string;
}

@ApiTags('settings')
@Controller({ path: 'settings', version: '1' })
export class SettingsController {
  constructor(private readonly settings: SettingsService, private readonly audit: AuditService) {}

  @Public()
  @Get('public')
  publicSettings() {
    return this.settings.publicSettings();
  }

  @ApiBearerAuth()
  @Roles(Role.SUPER_ADMIN)
  @Get()
  async get() {
    return { settings: await this.settings.get(), integrations: this.settings.integrations() };
  }

  @ApiBearerAuth()
  @Roles(Role.SUPER_ADMIN)
  @Patch()
  async update(@CurrentUser() user: JwtUser, @Body() dto: UpdateSettingsDto, @Req() req: Request) {
    const before = await this.settings.get();
    const updated = await this.settings.update(dto, user.sub);
    const changes = Object.fromEntries(
      Object.keys(dto).map((k) => [k, { from: (before as any)[k], to: (dto as any)[k] }]),
    );
    await this.audit.log({
      actor: user, action: 'settings.updated', targetType: 'settings', metadata: changes, ip: req.ip,
      severity: 'commissionPercent' in dto || 'paymentsEnabled' in dto ? 'critical' : 'warning',
    });
    return updated;
  }
}

@Global()
@Module({ controllers: [SettingsController], providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
