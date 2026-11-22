import { Injectable, Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import {
  AuthSessionRevokeReason,
  Prisma,
  UserStatus,
} from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { Clock } from './clock';
import { OtpService, VerifiedOtp } from './otp.service';
import { RefreshTokenPayload, TokenService } from './token.service';
import { runWithSingleRetry } from './transaction-retry';

export interface LogoutResult {
  /** `true` khi lần gọi này là lần thu hồi phiên (không phải lần lặp lại / token lạ). */
  sessionRevoked: boolean;
}

export interface LogoutAllResult {
  revokedSessions: number;
}

export type ResetPasswordResult =
  | { ok: true; revokedSessions: number }
  | { ok: false; reason: 'OTP_NOT_CONSUMABLE' | 'USER_NOT_FOUND' }
  | { ok: false; reason: 'ACCOUNT_NOT_USABLE'; status: UserStatus };

type ResetRejection = Extract<ResetPasswordResult, { ok: false }>;

/** Ném trong callback để Prisma rollback (kể cả việc tiêu thụ OTP); bắt ngay bên ngoài. */
class ResetRejected extends Error {
  constructor(readonly rejection: ResetRejection) {
    super(`reset rejected: ${rejection.reason}`);
  }
}

@Injectable()
export class SessionRevocationService {
  private readonly logger = new Logger(SessionRevocationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
  ) {}

  async logout(input: {
    refreshToken: string | undefined;
  }): Promise<LogoutResult> {
    if (input.refreshToken === undefined) {
      return { sessionRevoked: false };
    }
    const payload = this.verify(input.refreshToken);
    if (payload === null) {
      return { sessionRevoked: false };
    }

    // Đọc thường, ngoài transaction, CHỈ để biết khóa phiên nào.
    const pre = await this.prisma.refreshToken.findUnique({
      where: { id: payload.jti },
      select: { userId: true, sessionId: true, tokenHash: true },
    });
    if (
      pre === null ||
      pre.sessionId === null ||
      pre.userId !== payload.sub ||
      pre.tokenHash !== this.tokens.hashToken(input.refreshToken)
    ) {
      return { sessionRevoked: false };
    }
    const sessionId = pre.sessionId;
    const userId = pre.userId;

    const sessionRevoked = await this.inTransaction(async (tx) => {
      // Khóa phiên: câu lệnh ĐẦU TIÊN (cùng thứ tự với rotate)
      const locked = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM auth_sessions WHERE id = ${sessionId} AND user_id = ${userId} FOR UPDATE`,
      );
      if (locked.length === 0) {
        return false;
      }
      const now = this.clock.now();
      const revoked = await tx.authSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: now, revokedReason: AuthSessionRevokeReason.LOGOUT },
      });
      if (revoked.count === 0) {
        // Đã thu hồi (logout lần hai, reuse, đổi mật khẩu…): token đã bị thu hồi cùng lúc.
        return false;
      }
      await tx.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now },
      });
      return true;
    });

    return { sessionRevoked };
  }

  async logoutAll(input: { userId: string }): Promise<LogoutAllResult> {
    const revokedSessions = await this.inTransaction((tx) =>
      this.revokeAllSessions(
        tx,
        input.userId,
        AuthSessionRevokeReason.LOGOUT_ALL,
      ),
    );
    return { revokedSessions };
  }

  /**
   * Đặt lại mật khẩu: MỘT transaction, thứ tự OTP → User → Session → Token
   *
   * `verified` lấy từ `OtpService.checkCode` (chạy ngoài transaction; lần thử đã được
   * đếm và đã commit). `passwordHash` đã băm bằng bcrypt TRƯỚC khi gọi (TX-5)
   * Từ chối nghiệp vụ rollback toàn bộ: OTP chưa bị tiêu thụ, mật khẩu không đổi
   */
  async resetPassword(input: {
    verified: VerifiedOtp;
    passwordHash: string;
  }): Promise<ResetPasswordResult> {
    const { verified, passwordHash } = input;
    try {
      const revokedSessions = await this.inTransaction(async (tx) => {
        // 1) OTP: câu lệnh ĐẦU TIÊN của transaction.
        const consumed = await this.otp.consumeWithin(tx, verified);
        if (!consumed) {
          throw new ResetRejected({ ok: false, reason: 'OTP_NOT_CONSUMABLE' });
        }

        // 2) User: khóa rồi mới đọc. FOR NO KEY UPDATE (như SessionService) để
        //    không deadlock với rotate, và để login đồng thời phải xếp hàng.
        const locked = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM "User" WHERE id = ${verified.userId} FOR NO KEY UPDATE`,
        );
        if (locked.length === 0) {
          throw new ResetRejected({ ok: false, reason: 'USER_NOT_FOUND' });
        }
        const user = await tx.user.findUnique({
          where: { id: verified.userId },
          select: { status: true },
        });
        if (user === null) {
          throw new ResetRejected({ ok: false, reason: 'USER_NOT_FOUND' });
        }
        if (user.status !== UserStatus.ACTIVE) {
          throw new ResetRejected({
            ok: false,
            reason: 'ACCOUNT_NOT_USABLE',
            status: user.status,
          });
        }

        await tx.user.update({
          where: { id: verified.userId },
          data: { passwordHash },
          select: { id: true },
        });

        // 3) Session rồi Token: thu hồi mọi phiên.
        return this.revokeAllSessions(
          tx,
          verified.userId,
          AuthSessionRevokeReason.PASSWORD_RESET,
        );
      });
      return { ok: true, revokedSessions };
    } catch (error) {
      if (error instanceof ResetRejected) {
        return error.rejection;
      }
      throw error;
    }
  }

  /**
   * Khóa mọi phiên chưa thu hồi của user theo `ORDER BY id`, ghi lý do, rồi thu hồi
   * token. Gọi trong transaction; `now` lấy sau khi có khóa.
   *
   * Token được chọn theo ĐÚNG tập phiên đã khóa (cộng token cũ chưa có phiên):
   * không theo `user_id` một mình, vì như vậy sẽ chạm token của một phiên mới
   * vừa commit (chưa bị khóa, chưa bị thu hồi) và để lại phiên sống mà token chết
   */
  private async revokeAllSessions(
    tx: Prisma.TransactionClient,
    userId: string,
    reason: AuthSessionRevokeReason,
  ): Promise<number> {
    const locked = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM auth_sessions WHERE user_id = ${userId} AND revoked_at IS NULL ORDER BY id FOR UPDATE`,
    );
    const sessionIds = locked.map((row) => row.id);
    const now = this.clock.now();

    let revokedSessions = 0;
    if (sessionIds.length > 0) {
      const revoked = await tx.authSession.updateMany({
        where: { id: { in: sessionIds }, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
      });
      revokedSessions = revoked.count;
    }

    // `session_id` NULL: refresh token cấp trước khi có phiên. Refresh đã từ chối
    // chúng, nhưng vẫn đánh dấu thu hồi để giữ hành vi cũ ("mọi token của user").
    await tx.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        OR: [{ sessionId: { in: sessionIds } }, { sessionId: null }],
      },
      data: { revokedAt: now },
    });
    return revokedSessions;
  }

  /** `null` = token không hợp lệ về mặt xác thực; lỗi khác (vd. thiếu secret) ném ra. */
  private verify(token: string): RefreshTokenPayload | null {
    try {
      return this.tokens.verifyRefreshTokenIgnoringExpiry(token);
    } catch (error) {
      if (
        error instanceof jwt.JsonWebTokenError ||
        (error instanceof Error && error.message === 'Invalid refresh token')
      ) {
        return null;
      }
      throw error;
    }
  }

  private inTransaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runWithSingleRetry(
      () => this.prisma.$transaction(work),
      () =>
        this.logger.warn(
          'Transaction thu hồi phiên bị xung đột, thử lại một lần',
        ),
    );
  }
}
