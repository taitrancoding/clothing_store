import { Module } from '@nestjs/common';
import { AUTH_CONFIG, loadAuthConfig } from './auth.config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { Clock, SystemClock } from './clock';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { MailService } from './mail.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { SessionRotationService } from './session-rotation.service';
import { SessionService } from './session.service';
import { TokenService } from './token.service';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';

@Module({
  imports: [
    // rate limiting for auth endpoints
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000,
        limit: 5,
      },
      {
        name: 'long',
        ttl: 60000,
        limit: 10,
      },
    ]),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    TokenService,
    OtpService,
    MailService,
    SessionService,
    SessionRotationService,
    { provide: Clock, useClass: SystemClock },
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    JwtAuthGuard,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
  exports: [AuthService, JwtAuthGuard, TokenService],
})
export class AuthModule {}
