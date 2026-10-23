import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AuthOtpPurpose,
  Prisma,
  UserRole,
  UserStatus,
} from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { Actor } from '../users/identity/actor';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_PUBLIC_USER_SELECT,
  AUTH_USER_SELECT,
  GENERIC_CREDENTIALS_MESSAGE,
  GENERIC_FORGOT_MESSAGE,
  GENERIC_OTP_MESSAGE,
  GENERIC_RESEND_MESSAGE,
  LOGIN_DUMMY_PASSWORD_HASH,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from './auth.constants';
import { EmailOnlyDto } from './dto/email-only.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { MailService } from './mail.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

type AuthUser = Prisma.UserGetPayload<{ select: typeof AUTH_USER_SELECT }>;
type PublicUser = Prisma.UserGetPayload<{
  select: typeof AUTH_PUBLIC_USER_SELECT;
}>;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly otp: OtpService,
    private readonly mail: MailService,
  ) {}

  async register(dto: RegisterDto) {
    const passwordHash = await this.passwords.hash(dto.password);

    try {
      const user = await this.prisma.user.create({
        data: {
          email: dto.email,
          passwordHash,
          fullName: dto.fullName,
          phone: dto.phone,
          roles: [UserRole.USER],
        },
        select: AUTH_PUBLIC_USER_SELECT,
      });

      await this.issueOtp(user.id, user.email, AuthOtpPurpose.VERIFY_EMAIL);

      return {
        message:
          'Registration successful. Verify your email with the OTP sent.',
        user,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });

    const passwordOk = await this.passwords.compare(
      dto.password,
      user?.passwordHash ?? LOGIN_DUMMY_PASSWORD_HASH,
    );

    if (!user || !passwordOk) {
      throw new UnauthorizedException(GENERIC_CREDENTIALS_MESSAGE);
    }

    this.assertAccountUsable(user);

    if (!user.emailVerifiedAt) {
      throw new ForbiddenException(
        'Email is not verified. Request a new OTP and verify before logging in.',
      );
    }

    return this.issueSession(user);
  }

  async verifyEmail(dto: VerifyEmailDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });
    if (!user) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    // kiểm tra status của user
    this.assertAccountUsable(user);
    // kiểm tra và tiêu hủy otp
    await this.consumeOtp(user, AuthOtpPurpose.VERIFY_EMAIL, dto.code);

    //update email nếu xá thực thành công
    const verified = await this.prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
      select: AUTH_USER_SELECT,
    });

    return this.issueSession(verified);
  }

  async resendVerification(dto: EmailOnlyDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });

    if (user && !user.emailVerifiedAt && user.status === UserStatus.ACTIVE) {
      await this.issueOtp(user.id, user.email, AuthOtpPurpose.VERIFY_EMAIL);
    }

    return { message: GENERIC_RESEND_MESSAGE };
  }

  async forgotPassword(dto: EmailOnlyDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });

    if (user && user.status === UserStatus.ACTIVE) {
      await this.issueOtp(user.id, user.email, AuthOtpPurpose.RESET_PASSWORD);
    }

    return { message: GENERIC_FORGOT_MESSAGE };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });
    if (!user) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    this.assertAccountUsable(user);
    await this.consumeOtp(user, AuthOtpPurpose.RESET_PASSWORD, dto.code);

    const passwordHash = await this.passwords.hash(dto.password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    return { message: 'Password has been reset. You can login now.' };
  }

  async refresh(dto: RefreshTokenDto) {
    const record = await this.findActiveRefresh(dto.refreshToken);
    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
      select: AUTH_USER_SELECT,
    });
    if (!user) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    this.assertAccountUsable(user);
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException('Email is not verified');
    }

    await this.prisma.refreshToken.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });

    return this.issueSession(user);
  }

  async logout(actor: Actor, dto: RefreshTokenDto) {
    const record = await this.findActiveRefresh(dto.refreshToken);
    if (record.userId !== actor.id) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    await this.prisma.refreshToken.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });

    return { revoked: true };
  }

  async logoutAll(actor: Actor) {
    await this.prisma.refreshToken.updateMany({
      where: { userId: actor.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { revoked: true };
  }

  //cấp phát phiên đăng nhập mới và refresh token mới cho user
  private async issueSession(user: AuthUser) {
    const refreshId = this.tokens.newId();
    const refreshToken = this.tokens.signRefreshToken(user.id, refreshId);
    const accessToken = this.tokens.signAccessToken(user.id);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);

    await this.prisma.refreshToken.create({
      data: {
        id: refreshId,
        userId: user.id,
        tokenHash: this.tokens.hashToken(refreshToken),
        expiresAt,
      },
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: this.toPublicUser(user),
    };
  }

  // chống spam gửi OTP, tạo OTP mới
  private async issueOtp(
    userId: string,
    email: string,
    purpose: AuthOtpPurpose,
  ) {
    const latest = await this.prisma.authOtp.findFirst({
      where: { userId, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    // nếu chưa hết thời gian chờ gửi lại OTP thì báo lỗi
    if (
      latest &&
      Date.now() - latest.createdAt.getTime() <
        OTP_RESEND_COOLDOWN_SECONDS * 1000
    ) {
      throw new BadRequestException(
        'Please wait before requesting another code',
      );
    }

    // vô hiệu hóa OTP cũ
    if (latest) {
      await this.prisma.authOtp.update({
        where: { id: latest.id },
        data: { consumedAt: new Date() },
      });
    }

    const code = this.otp.generateCode();
    await this.prisma.authOtp.create({
      data: {
        userId,
        purpose,
        codeHash: this.otp.hashCode(userId, purpose, code),
        expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
      },
    });

    await this.mail.sendOtpEmail(email, purpose, code);
  }

  // xử lý khi người dùng nhập OTP
  private async consumeOtp(
    user: AuthUser,
    purpose: AuthOtpPurpose,
    code: string,
  ) {
    const otp = await this.prisma.authOtp.findFirst({
      where: { userId: user.id, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    if (!otp || otp.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    // nếu quá số lần nhập cho phép sẽ hủy đi OTP hiện tại
    if (otp.attemptCount >= OTP_MAX_ATTEMPTS) {
      await this.prisma.authOtp.update({
        where: { id: otp.id },
        data: { consumedAt: new Date() },
      });
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    if (!this.otp.matches(user.id, purpose, code, otp.codeHash)) {
      await this.prisma.authOtp.update({
        where: { id: otp.id },
        data: { attemptCount: { increment: 1 } },
      });
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    await this.prisma.authOtp.update({
      where: { id: otp.id },
      data: { consumedAt: new Date() },
    });
  }

  private async findActiveRefresh(refreshToken: string) {
    let payload: { sub: string; jti: string };
    try {
      payload = this.tokens.verifyRefreshToken(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const record = await this.prisma.refreshToken.findUnique({
      where: { id: payload.jti },
    });
    const tokenHash = this.tokens.hashToken(refreshToken);
    const hashOk =
      !!record &&
      record.tokenHash === tokenHash &&
      record.userId === payload.sub;

    if (
      !record ||
      !hashOk ||
      record.revokedAt ||
      record.expiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return record;
  }

  private assertAccountUsable(user: Pick<AuthUser, 'status'>) {
    if (user.status === UserStatus.BANNED) {
      throw new ForbiddenException('Account is banned');
    }
    if (user.status === UserStatus.SUSPENDED) {
      throw new ForbiddenException('Account is suspended');
    }
  }

  private toPublicUser(user: AuthUser): PublicUser {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      status: user.status,
      roles: user.roles,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
