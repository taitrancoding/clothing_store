import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { AuthService } from './auth.service';
import { EmailOnlyDto } from './dto/email-only.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation } from '@nestjs/swagger';

@Controller('auth')
@ApiTags('Auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @ApiOperation({ summary: 'Đăng ký tài khoản' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Throttle({ long: { limit: 3, ttl: 60000 } })
  @Post('login')
  @ApiOperation({ summary: 'Đăng nhập tài khoản' })
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }
  @Post('verify-email')
  @ApiOperation({ summary: 'Xác thực email' })
  @HttpCode(200)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto);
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
  @ApiOperation({ summary: 'Gửi lại mật khẩu' })
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Refresh Token' })
  @HttpCode(200)
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @ApiOperation({ summary: 'Đăng xuất tài khoản' })
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  logout(@CurrentActor() actor: Actor, @Body() dto: RefreshTokenDto) {
    return this.authService.logout(actor, dto);
  }

  @Post('logout-all')
  @ApiOperation({ summary: 'Đăng xuất tất cả thiết bị' })
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  logoutAll(@CurrentActor() actor: Actor) {
    return this.authService.logoutAll(actor);
  }
}
