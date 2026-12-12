import { Body, Controller, Get, Global, Headers, HttpCode, Module, Param, Post, Query, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { AdminPermission, Role } from '@kickoff/shared';
import { PaymentsService } from './payments.service.js';
import { RazorpayGateway } from './razorpay.gateway.js';
import { CurrentUser, Public, RequirePermissions, Roles, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import { PaginationQuery } from '../../common/utils/pagination.js';
import { PRIZE_STATUSES, REFUND_STATUSES, TRANSACTION_STATUSES } from '../../common/utils/enums.js';

class VerifyPaymentDto {
  @Matches(/^order_[A-Za-z0-9]+$/) orderId: string;
  @Matches(/^pay_[A-Za-z0-9]+$/) paymentId: string;
  @IsString() @MinLength(32) @MaxLength(128) signature: string;
}
class RefundRequestDto {
  @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}
class ReviewRefundDto {
  @IsIn(['approve', 'reject']) action: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
class ReviewPrizeDto {
  @IsIn(['approve', 'reject', 'mark_paid']) action: 'approve' | 'reject' | 'mark_paid';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsString() @MaxLength(100) payoutReference?: string;
  @IsOptional() @IsString() @MaxLength(40) payoutMethod?: string;
}
class StatusQuery extends PaginationQuery {
  @IsOptional() @IsString() status?: string;
}
class TxQuery extends PaginationQuery {
  @IsOptional() @IsIn(TRANSACTION_STATUSES) status?: string;
}
class RefundQuery extends PaginationQuery {
  @IsOptional() @IsIn(REFUND_STATUSES) status?: string;
}
class PrizeQuery extends PaginationQuery {
  @IsOptional() @IsIn(PRIZE_STATUSES) status?: string;
}

@ApiTags('payments')
@Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @ApiBearerAuth()
  @Post('verify')
  @HttpCode(200)
  verify(@CurrentUser() u: JwtUser, @Body() dto: VerifyPaymentDto) {
    return this.payments.verifyCheckout(u, dto);
  }

  /** Razorpay webhook. Authenticated by HMAC signature over the raw body, not by JWT. */
  @Public()
  @SkipThrottle()
  @ApiExcludeEndpoint()
  @Post('webhook')
  @HttpCode(200)
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
    @Body() body: any,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature, eventId, body);
  }

  @ApiBearerAuth()
  @Get('history')
  history(@CurrentUser() u: JwtUser, @Query() q: PaginationQuery) {
    return this.payments.history(u.sub, q.page, q.limit);
  }

  @ApiBearerAuth()
  @Get('refunds/mine')
  myRefunds(@CurrentUser() u: JwtUser, @Query() q: RefundQuery) {
    return this.payments.listRefunds(q, u.sub);
  }

  @ApiBearerAuth()
  @Get('prizes/mine')
  myPrizes(@CurrentUser() u: JwtUser, @Query() q: PrizeQuery) {
    return this.payments.listPrizes(q, { recipient: u.sub });
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.TRANSACTIONS)
  @Get('admin/transactions')
  transactions(@Query() q: TxQuery) {
    return this.payments.listTransactions(q);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.REFUNDS)
  @Get('admin/refunds')
  refunds(@Query() q: RefundQuery) {
    return this.payments.listRefunds(q);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.REFUNDS)
  @Post('admin/refunds/:id/review')
  reviewRefund(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewRefundDto) {
    return this.payments.reviewRefund(id, u, dto.action, dto.note);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.PRIZES)
  @Get('admin/prizes')
  prizes(@Query() q: PrizeQuery) {
    return this.payments.listPrizes(q);
  }

  @ApiBearerAuth()
  @Roles(Role.ADMIN)
  @RequirePermissions(AdminPermission.PRIZES)
  @Post('admin/prizes/:id/review')
  reviewPrize(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewPrizeDto) {
    return this.payments.reviewPrize(id, u, dto);
  }

  @ApiBearerAuth()
  @Get(':id')
  receipt(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.payments.receipt(id, u);
  }

  @ApiBearerAuth()
  @Post(':id/refund-request')
  requestRefund(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: RefundRequestDto) {
    return this.payments.requestRefund(u, id, dto.reason);
  }
}

@Global()
@Module({ controllers: [PaymentsController], providers: [PaymentsService, RazorpayGateway], exports: [PaymentsService, RazorpayGateway] })
export class PaymentsModule {}
