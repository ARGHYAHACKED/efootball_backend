import { Body, Controller, Get, Module, Param, Post, Query, UploadedFile, UseInterceptors, Req } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminPermission, Role } from '@kickoff/shared';
import { ResultsService } from './results.service.js';
import { DisputeDto, ResolveDisputeDto, SubmitResultDto, VerifiedResultDto } from './dto/result.dto.js';
import { CurrentUser, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { PaginationQuery } from '../../common/utils/pagination.js';
import { RESULT_STATUSES } from '../../common/utils/enums.js';
import { MAX_UPLOAD_BYTES, publicBaseOf } from '../uploads/uploads.module.js';
import type { Request } from 'express';

class EvidenceBody {
  @IsOptional() @IsString() @MaxLength(200) caption?: string;
}
class DisputeQuery extends PaginationQuery {
  @IsOptional() @IsIn(RESULT_STATUSES) status?: string;
}

@ApiTags('results')
@ApiBearerAuth()
@Controller({ version: '1' })
export class ResultsController {
  constructor(private readonly results: ResultsService) {}

  @Post('matches/:id/results')
  submit(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: SubmitResultDto) {
    return this.results.submit(id, u, dto);
  }

  @Roles(Role.ORGANIZER)
  @Post('matches/:id/results/verified')
  verified(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: VerifiedResultDto) {
    return this.results.recordVerified(id, u, dto);
  }

  @Post('matches/:id/evidence')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  evidence(
    @CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string,
    @UploadedFile() file: Express.Multer.File, @Body() body: EvidenceBody, @Req() req: Request,
  ) {
    return this.results.addEvidence(id, u, file, body.caption, publicBaseOf(req));
  }

  @Post('results/:id/confirm')
  confirm(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.results.confirm(id, u);
  }

  @Post('results/:id/dispute')
  dispute(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: DisputeDto) {
    return this.results.dispute(id, u, dto.reason);
  }

  /** Ownership/permission is checked in the service (organizer of that tournament, or admin with disputes permission). */
  @Roles(Role.ORGANIZER)
  @Post('results/:id/resolve')
  resolve(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ResolveDisputeDto) {
    return this.results.resolve(id, u, dto);
  }

  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.DISPUTES)
  @Get('admin/disputes')
  disputes(@Query() q: DisputeQuery) {
    return this.results.listDisputes(q);
  }
}

@Module({ controllers: [ResultsController], providers: [ResultsService], exports: [ResultsService] })
export class ResultsModule {}
