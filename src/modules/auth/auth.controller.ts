import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService, type IssuedTokens, type RequestMeta } from './auth.service.js';
import {
  ChangePasswordDto, EmailDto, GoogleAuthDto, LoginDto, RegisterDto, ResetPasswordDto, TokenDto,
} from './dto/auth.dto.js';
import { CurrentUser, Public, type JwtUser } from '../../common/decorators/auth.decorators.js';
import { ParseObjectIdPipe } from '../../common/utils/object-id.pipe.js';
import type { AppConfig } from '../../config/configuration.js';

export const REFRESH_COOKIE = 'ka_rt';

export function requestMeta(req: Request): RequestMeta {
  return { ip: req.ip, userAgent: req.headers['user-agent'] };
}

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  private readonly secure: boolean;

  constructor(private readonly auth: AuthService, config: ConfigService) {
    this.secure = config.getOrThrow<AppConfig>('app').isProduction;
  }

  private respond(res: Response, tokens: IssuedTokens) {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax',
      path: '/api/v1/auth',
      expires: tokens.refreshExpires,
    });
    return { accessToken: tokens.accessToken, user: tokens.user };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.register(dto, requestMeta(req)));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(dto, requestMeta(req)));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('google')
  async google(@Body() dto: GoogleAuthDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.googleLogin(dto.idToken, requestMeta(req)));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      return this.respond(res, await this.auth.refresh(req.cookies?.[REFRESH_COOKIE], requestMeta(req)));
    } catch (err) {
      res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
      throw err;
    }
  }

  @Public()
  @HttpCode(200)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE]);
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    return { ok: true };
  }

  @ApiBearerAuth()
  @HttpCode(200)
  @Post('logout-all')
  async logoutAll(@CurrentUser() user: JwtUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(user.sub);
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    return { ok: true };
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentUser() user: JwtUser) {
    return this.auth.me(user.sub);
  }

  @ApiBearerAuth()
  @Get('sessions')
  sessions(@CurrentUser() user: JwtUser, @Req() req: Request) {
    return this.auth.listSessions(user.sub, req.cookies?.[REFRESH_COOKIE]);
  }

  @ApiBearerAuth()
  @Delete('sessions/:id')
  revoke(@CurrentUser() user: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.auth.revokeSession(user.sub, id);
  }

  @Public()
  @HttpCode(200)
  @Post('verify-email')
  verify(@Body() dto: TokenDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 300_000 } })
  @HttpCode(200)
  @Post('resend-verification')
  resend(@CurrentUser() user: JwtUser) {
    return this.auth.resendVerification(user.sub);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 300_000 } })
  @HttpCode(200)
  @Post('forgot-password')
  forgot(@Body() dto: EmailDto, @Req() req: Request) {
    return this.auth.forgotPassword(dto.email, requestMeta(req));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 300_000 } })
  @HttpCode(200)
  @Post('reset-password')
  reset(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.auth.resetPassword(dto.token, dto.password, requestMeta(req));
  }

  @ApiBearerAuth()
  @HttpCode(200)
  @Post('change-password')
  change(@CurrentUser() user: JwtUser, @Body() dto: ChangePasswordDto, @Req() req: Request) {
    return this.auth.changePassword(user.sub, dto, requestMeta(req));
  }
}
