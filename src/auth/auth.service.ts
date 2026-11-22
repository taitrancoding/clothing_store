import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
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
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
} from './auth.constants';
import {
  accountNotUsableOnRefresh,
  authSessionEnded,
  emailNotVerifiedOnRefresh,
  refreshAlreadyRotated,
} from './auth-errors';
import { EmailOnlyDto } from './dto/email-only.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { MailService } from './mail.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { SessionRevocationService } from './session-revocation.service';
import { SessionRotationService } from './session-rotation.service';
import { CreateSessionResult, SessionService } from './session.service';
import { TokenService } from './token.service';

type AuthUser = Prisma.UserGetPayload<{ select: typeof AUTH_USER_SELECT }>;
type PublicUser = Prisma.UserGetPayload<{
  select: typeof AUTH_PUBLIC_USER_SELECT;
}>;

/** Body của login, verify-email và refresh (V2 §9.1). KHÔNG có refresh token. */
export interface AuthSessionResponse {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: PublicUser;
}

/**
 * Kết quả cấp phiên / xoay token. Controller đặt `refreshToken` vào cookie HttpOnly
 * và chỉ trả `response` cho client; refresh token không bao giờ vào body.
 */
export interface IssuedSession {
  response: AuthSessionResponse;
  refreshToken: string;
  refreshExpiresAt: Date;
}

interface SessionTokens {
  sessionId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: PublicUser;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly otp: OtpService,
    private readonly mail: MailService,
    private readonly sessions: SessionService,
    private readonly rotation: SessionRotationService,
    private readonly revocation: SessionRevocationService,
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

  async login(dto: LoginDto): Promise<IssuedSession> {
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
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_LOGIN_MESSAGE);
    }

    // Tạo phiên trong MỘT transaction, kiểm tra lại dưới khóa: tài khoản vừa bị khóa
    // hoặc mật khẩu vừa đổi giữa lúc so bcrypt và lúc tạo phiên thì bị từ chối.
    const created = await this.sessions.createForLogin({
      userId: user.id,
      expectedPasswordHash: user.passwordHash,
    });
    if (created.ok === false) {
      throw this.createSessionRejection(created, 'login');
    }
    return this.issue(created.session);
  }

  async verifyEmail(dto: VerifyEmailDto): Promise<IssuedSession> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: AUTH_USER_SELECT,
    });
    if (!user) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    // kiểm tra status của user
    this.assertAccountUsable(user);

    // Ghi nhận lần thử rồi so mã (ngoài transaction); việc tiêu thụ OTP, ghi
    // email_verified_at và tạo phiên nằm CHUNG một transaction trong SessionService.
    const checked = await this.otp.checkCode({
      userId: user.id,
      purpose: AuthOtpPurpose.VERIFY_EMAIL,
      code: dto.code,
    });
    if (!checked.ok) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    const created = await this.sessions.createForEmailVerification({
      verified: checked.verified,
    });
    if (created.ok === false) {
      throw this.createSessionRejection(created, 'verifyEmail');
    }
    return this.issue(created.session);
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

    const checked = await this.otp.checkCode({
      userId: user.id,
      purpose: AuthOtpPurpose.RESET_PASSWORD,
      code: dto.code,
    });
    if (!checked.ok) {
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    // bcrypt chạy TRƯỚC transaction (TX-5); transaction chỉ giữ khóa trong thời gian ngắn.
    const passwordHash = await this.passwords.hash(dto.password);
    const reset = await this.revocation.resetPassword({
      verified: checked.verified,
      passwordHash,
    });
    if (reset.ok === false) {
      if (reset.reason === 'ACCOUNT_NOT_USABLE') {
        throw this.accountNotUsable(reset.status);
      }
      throw new BadRequestException(GENERIC_OTP_MESSAGE);
    }

    return { message: 'Password has been reset. You can login now.' };
  }

  /**
   * Xoay refresh token (V2 §11.2–§11.3). `refreshToken` lấy từ COOKIE, không từ body.
   * Ánh xạ kết quả của `SessionRotationService` sang HTTP theo bảng §9.3.
   */
  async refresh(refreshToken: string | undefined): Promise<IssuedSession> {
    if (refreshToken === undefined) {
      throw authSessionEnded();
    }

    const result = await this.rotation.rotate({ refreshToken });
    if (result.ok === false) {
      switch (result.reason) {
        // Không phân biệt ra ngoài: token lạ, phiên hết, hay reuse đều là 401 như nhau.
        case 'INVALID_TOKEN':
        case 'SESSION_ENDED':
        case 'REUSE_DETECTED':
          throw authSessionEnded();
        case 'ALREADY_ROTATED':
          throw refreshAlreadyRotated(result.retryAfterMs);
        case 'ACCOUNT_NOT_USABLE':
          throw accountNotUsableOnRefresh();
        case 'EMAIL_NOT_VERIFIED':
          throw emailNotVerifiedOnRefresh();
        case 'INVARIANT_VIOLATION':
          // Đã log mức error ở SessionRotationService. Không lộ chi tiết, giữ cookie.
          throw new InternalServerErrorException();
        default:
          return assertNever(result);
      }
    }
    return this.issue(result.rotated);
  }

  /** Không cần access token; luôn thành công với mọi cookie (V2 §11.4). */
  async logout(refreshToken: string | undefined) {
    await this.revocation.logout({ refreshToken });
    return { revoked: true };
  }

  async logoutAll(actor: Actor) {
    await this.revocation.logoutAll({ userId: actor.id });
    return { revoked: true };
  }

  /** Ký access token (có `sid`) và gói refresh token để controller đặt vào cookie. */
  private issue(session: SessionTokens): IssuedSession {
    return {
      response: {
        accessToken: this.tokens.signAccessToken(
          session.user.id,
          session.sessionId,
        ),
        tokenType: 'Bearer',
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: session.user,
      },
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
    };
  }

  /** Ánh xạ từ chối của `SessionService` sang lỗi HTTP, giữ nguyên thông báo hiện có. */
  private createSessionRejection(
    rejected: Extract<CreateSessionResult, { ok: false }>,
    flow: 'login' | 'verifyEmail',
  ): HttpException {
    switch (rejected.reason) {
      case 'ACCOUNT_NOT_USABLE':
        return this.accountNotUsable(rejected.status);
      case 'EMAIL_NOT_VERIFIED':
        return new ForbiddenException(EMAIL_NOT_VERIFIED_LOGIN_MESSAGE);
      case 'CREDENTIALS_CHANGED':
        return new UnauthorizedException(GENERIC_CREDENTIALS_MESSAGE);
      case 'USER_NOT_FOUND':
        return flow === 'login'
          ? new UnauthorizedException(GENERIC_CREDENTIALS_MESSAGE)
          : new BadRequestException(GENERIC_OTP_MESSAGE);
      case 'OTP_NOT_CONSUMABLE':
        return new BadRequestException(GENERIC_OTP_MESSAGE);
      default:
        return assertNever(rejected);
    }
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

  private assertAccountUsable(user: Pick<AuthUser, 'status'>) {
    if (user.status !== UserStatus.ACTIVE) {
      throw this.accountNotUsable(user.status);
    }
  }

  private accountNotUsable(status: UserStatus): ForbiddenException {
    if (status === UserStatus.BANNED) {
      return new ForbiddenException('Account is banned');
    }
    if (status === UserStatus.SUSPENDED) {
      return new ForbiddenException('Account is suspended');
    }
    return new ForbiddenException('Account is not active');
  }
}

const EMAIL_NOT_VERIFIED_LOGIN_MESSAGE =
  'Email is not verified. Request a new OTP and verify before logging in.';

function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}
