import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AuthSessionRevokeReason,
  Prisma,
  UserStatus,
} from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AUTH_PUBLIC_USER_SELECT,
  AUTH_USER_SELECT,
  REFRESH_TOKEN_TTL_SECONDS,
} from './auth.constants';
import { AUTH_CONFIG, AuthConfig } from './auth.config';
import { Clock } from './clock';
import { OtpService, VerifiedOtp } from './otp.service';
import {
  refreshTokenExpiresAt,
  selectSessionsToEvict,
  sessionExpiresAt,
} from './session-policy';
import { TokenService } from './token.service';

type PublicUser = Prisma.UserGetPayload<{
  select: typeof AUTH_PUBLIC_USER_SELECT;
}>;

export interface CreatedSession {
  sessionId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionExpiresAt: Date;
  evictedSessionIds: string[];
  user: PublicUser;
}

export type CreateSessionResult =
  | { ok: true; session: CreatedSession }
  | {
      ok: false;
      reason:
        | 'USER_NOT_FOUND'
        | 'EMAIL_NOT_VERIFIED'
        | 'CREDENTIALS_CHANGED'
        | 'OTP_NOT_CONSUMABLE';
    }
  | { ok: false; reason: 'ACCOUNT_NOT_USABLE'; status: UserStatus };

type Rejection = Extract<CreateSessionResult, { ok: false }>;

type SessionKind =
  | { kind: 'login'; userId: string; expectedPasswordHash: string }
  | { kind: 'verifyEmail'; verified: VerifiedOtp };

class SessionRejected extends Error {
  constructor(readonly rejection: Rejection) {
    super(`session rejected: ${rejection.reason}`);
  }
}

/** Mã lỗi deadlock / xung đột ghi: thử lại đúng một lần (TX-4). */
function isRetryableTransactionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidates: unknown[] = [];
  const e = error as {
    code?: unknown;
    meta?: { code?: unknown };
    cause?: { code?: unknown; originalCode?: unknown };
  };
  candidates.push(e.code, e.meta?.code, e.cause?.code, e.cause?.originalCode);
  return candidates.some((code) => code === 'P2034' || code === '40P01');
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  /** `expectedPasswordHash` là hash mà bước bcrypt (ngoài transaction) đã so khớp. */
  createForLogin(input: {
    userId: string;
    expectedPasswordHash: string;
  }): Promise<CreateSessionResult> {
    return this.create({ kind: 'login', ...input });
  }

  /** `verified` lấy từ `OtpService.checkCode` (đã chạy ngoài transaction). */
  createForEmailVerification(input: {
    verified: VerifiedOtp;
  }): Promise<CreateSessionResult> {
    return this.create({ kind: 'verifyEmail', verified: input.verified });
  }

  private async create(kind: SessionKind): Promise<CreateSessionResult> {
    try {
      const session = await this.inTransaction((tx) => this.run(tx, kind));
      return { ok: true, session };
    } catch (error) {
      if (error instanceof SessionRejected) {
        return error.rejection;
      }
      throw error;
    }
  }

  /** Thử lại đúng MỘT lần với deadlock / xung đột ghi; lần hai lỗi thì ném ra. */
  private async inTransaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(work);
    } catch (error) {
      if (!isRetryableTransactionError(error)) {
        throw error;
      }
      this.logger.warn('Transaction tạo phiên bị xung đột, thử lại một lần');
      return await this.prisma.$transaction(work);
    }
  }

  private async run(
    tx: Prisma.TransactionClient,
    kind: SessionKind,
  ): Promise<CreatedSession> {
    const userId = kind.kind === 'login' ? kind.userId : kind.verified.userId;

    // 1) OTP (chỉ verify-email): câu lệnh ĐẦU TIÊN của transaction.
    if (kind.kind === 'verifyEmail') {
      const consumed = await this.otp.consumeWithin(tx, kind.verified);
      if (!consumed) {
        throw new SessionRejected({
          ok: false,
          reason: 'OTP_NOT_CONSUMABLE',
        });
      }
    }

    // 2) User: khóa rồi mới đọc, để thấy trạng thái mới nhất sau khi chờ khóa.
    //    FOR NO KEY UPDATE (không phải FOR UPDATE) để không deadlock với rotate.
    const locked = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`,
    );
    if (locked.length === 0) {
      throw new SessionRejected({ ok: false, reason: 'USER_NOT_FOUND' });
    }
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: AUTH_USER_SELECT,
    });
    if (!user) {
      throw new SessionRejected({ ok: false, reason: 'USER_NOT_FOUND' });
    }

    // 3) Kiểm tra lại dưới khóa.
    if (
      kind.kind === 'login' &&
      user.passwordHash !== kind.expectedPasswordHash
    ) {
      throw new SessionRejected({ ok: false, reason: 'CREDENTIALS_CHANGED' });
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new SessionRejected({
        ok: false,
        reason: 'ACCOUNT_NOT_USABLE',
        status: user.status,
      });
    }
    if (kind.kind === 'login' && !user.emailVerifiedAt) {
      throw new SessionRejected({ ok: false, reason: 'EMAIL_NOT_VERIFIED' });
    }

    // Mốc thời gian lấy SAU khi đã giành được khóa (không bị lệch vì chờ khóa).
    const now = this.clock.now();

    // 4) verify-email: ghi email_verified_at cùng transaction với việc tiêu thụ OTP.
    //    Người đã xác thực rồi vẫn được tạo phiên (idempotent như hiện tại).
    let emailVerifiedAt = user.emailVerifiedAt;
    if (kind.kind === 'verifyEmail' && !emailVerifiedAt) {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: now },
        select: { emailVerifiedAt: true },
      });
      emailVerifiedAt = updated.emailVerifiedAt;
    }

    // 5) kiểm tra giới hạn thiết bị và đá bớt các máy cũ
    const lockedSessions = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM auth_sessions WHERE user_id = ${userId} AND revoked_at IS NULL ORDER BY id FOR UPDATE`,
    );
    const lockedIds = lockedSessions.map((row) => row.id);
    const active =
      lockedIds.length === 0
        ? []
        : await tx.authSession.findMany({
            where: {
              id: { in: lockedIds },
              revokedAt: null,
              expiresAt: { gt: now },
            },
            select: { id: true, lastUsedAt: true },
          });

    const evictedSessionIds = selectSessionsToEvict(
      active,
      this.config.session.maxActive,
    );
    if (evictedSessionIds.length > 0) {
      // revoked_at và revoked_reason phải đi cùng nhau (CHECK trong DB).
      await tx.authSession.updateMany({
        where: { id: { in: evictedSessionIds }, revokedAt: null },
        data: {
          revokedAt: now,
          revokedReason: AuthSessionRevokeReason.SESSION_LIMIT,
        },
      });
      await tx.refreshToken.updateMany({
        where: { sessionId: { in: evictedSessionIds }, revokedAt: null },
        data: { revokedAt: now },
      });
    }

    // 6) Tạo session mới và refresh token mới
    const sessionId = this.tokens.newId();
    const sessionExpires = sessionExpiresAt(
      now,
      user.roles,
      this.config.session,
    );
    await tx.authSession.create({
      data: {
        id: sessionId,
        userId,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: sessionExpires,
      },
      select: { id: true },
    });

    const tokenId = this.tokens.newId();
    const refreshExpires = refreshTokenExpiresAt(
      now,
      sessionExpires,
      REFRESH_TOKEN_TTL_SECONDS,
    );
    const refreshToken = this.tokens.signRefreshTokenUntil(
      userId,
      tokenId,
      refreshExpires,
    );
    await tx.refreshToken.create({
      data: {
        id: tokenId,
        userId,
        sessionId,
        parentId: null,
        tokenHash: this.tokens.hashToken(refreshToken),
        expiresAt: refreshExpires,
        createdAt: now,
      },
      select: { id: true },
    });

    return {
      sessionId,
      refreshToken,
      refreshExpiresAt: refreshExpires,
      sessionExpiresAt: sessionExpires,
      evictedSessionIds,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        status: user.status,
        roles: user.roles,
        emailVerifiedAt,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
    };
  }
}
