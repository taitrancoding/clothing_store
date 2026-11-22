import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { authSessionEnded, AuthSessionError } from './auth-errors';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from './auth-cookie';
import { AUTH_CONFIG, AuthConfig } from './auth.config';
import {
  AuthSessionResponse,
  AuthService,
  IssuedSession,
} from './auth.service';
import { Clock } from './clock';
import { CsrfProtected } from './decorators/csrf-protected.decorator';
import { EmailOnlyDto } from './dto/email-only.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

/**
 * Hợp đồng cookie (D9-B, V2 §7–§9):
 *  - access token: trong body, client giữ trong bộ nhớ, gửi bằng `Authorization: Bearer`;
 *  - refresh token: CHỈ trong cookie HttpOnly (không bao giờ trong body, không đọc từ body);
 *  - `login`, `verify-email`, `refresh`, `logout` đi qua CsrfGuard (V2 §8.1);
 *    `logout-all` xác thực bằng Bearer và `reset-password` bằng OTP: không dùng cookie
 *    làm thông tin xác thực nên không cần CSRF;
 *  - `Cache-Control: no-store` do `authNoStore` (middleware, đăng ký ở AuthModule).
 */
@Controller('auth')
@ApiTags('Auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly clock: Clock,
  ) {}

  @Post('register')
  @ApiOperation({ summary: 'Đăng ký tài khoản' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Throttle({ long: { limit: 3, ttl: 60000 } })
  @Post('login')
  @CsrfProtected({ requireJsonBody: true })
  @ApiOperation({
    summary: 'Đăng nhập tài khoản',
    description:
      'Trả access token trong body; refresh token được đặt trong cookie HttpOnly. ' +
      'Cần header `Origin` thuộc danh sách cho phép và `X-Shoppi-Client: web`.',
  })
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponse> {
    return this.withRefreshCookie(res, await this.authService.login(dto));
  }

  @Post('verify-email')
  @CsrfProtected({ requireJsonBody: true })
  @ApiOperation({
    summary: 'Xác thực email',
    description: 'Giống login: tạo phiên, đặt cookie refresh token.',
  })
  @HttpCode(200)
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponse> {
    return this.withRefreshCookie(res, await this.authService.verifyEmail(dto));
  }

  @Post('resend-verification')
  @ApiOperation({ summary: 'Gửi lại mã xác thực' })
  @HttpCode(200)
  resendVerification(@Body() dto: EmailOnlyDto) {
    return this.authService.resendVerification(dto);
  }

  @Throttle({ long: { limit: 1, ttl: 60000 } })
  @Post('forgot-password')
  @ApiOperation({ summary: 'Quên mật khẩu' })
  @HttpCode(200)
  forgotPassword(@Body() dto: EmailOnlyDto) {
    return this.authService.forgotPassword(dto);
  }

  @Post('reset-password')
  @ApiOperation({
    summary: 'Đặt lại mật khẩu',
    description:
      'Thu hồi mọi phiên của tài khoản và xóa cookie refresh token của trình duyệt đang gọi.',
  })
  @HttpCode(200)
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.resetPassword(dto);
    clearRefreshCookie(res, this.config);
    return result;
  }

  @Post('refresh')
  @CsrfProtected()
  @ApiOperation({
    summary: 'Refresh Token',
    description:
      'Không có body: refresh token đọc từ cookie. Xoay token, đặt cookie mới. ' +
      '409 REFRESH_ALREADY_ROTATED: thử lại sau `retryAfterMs`; 401 AUTH_SESSION_ENDED: phải đăng nhập lại.',
  })
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponse> {
    try {
      const issued = await this.authService.refresh(
        readRefreshCookie(req, this.config),
      );
      return this.withRefreshCookie(res, issued);
    } catch (error) {
      if (error instanceof AuthSessionError) {
        this.applyErrorCookieActions(res, error);
      }
      throw error;
    }
  }

  @Post('logout')
  @CsrfProtected()
  @ApiOperation({
    summary: 'Đăng xuất tài khoản',
    description:
      'Không cần access token, không có body: thu hồi phiên theo cookie và xóa cookie. Gọi lặp lại vẫn 200.',
  })
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.logout(
      readRefreshCookie(req, this.config),
    );
    clearRefreshCookie(res, this.config);
    return result;
  }

  @Post('logout-all')
  @ApiOperation({
    summary: 'Đăng xuất tất cả thiết bị',
    description:
      'Cần Bearer access token. Thu hồi mọi phiên và xóa cookie của trình duyệt đang gọi.',
  })
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async logoutAll(
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.logoutAll(actor);
    clearRefreshCookie(res, this.config);
    return result;
  }

  /**
   * Đặt cookie refresh token rồi trả phần body (không có refresh token).
   * Cookie không thể có Max-Age ≤ 0: nếu token vừa cấp chỉ còn dưới 1 giây thì
   * phiên coi như đã hết (xảy ra sát trần tuyệt đối): 401 AUTH_SESSION_ENDED.
   */
  private withRefreshCookie(
    res: Response,
    issued: IssuedSession,
  ): AuthSessionResponse {
    const now = this.clock.now();
    if (issued.refreshExpiresAt.getTime() - now.getTime() < 1000) {
      // `refresh` bắt AuthSessionError và xóa cookie; login/verify chưa từng đặt cookie.
      throw authSessionEnded();
    }
    setRefreshCookie(
      res,
      this.config,
      issued.refreshToken,
      issued.refreshExpiresAt,
      now,
    );
    return issued.response;
  }

  /** Thực hiện chỉ dẫn cookie / header mà lỗi phiên mang theo (V2 §7.4, §9.3). */
  private applyErrorCookieActions(
    res: Response,
    error: AuthSessionError,
  ): void {
    if (error.actions.clearCookie) {
      clearRefreshCookie(res, this.config);
    }
    if (error.actions.retryAfterMs !== undefined) {
      res.setHeader(
        'Retry-After',
        String(Math.max(1, Math.ceil(error.actions.retryAfterMs / 1000))),
      );
    }
  }
}
