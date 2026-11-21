import { Inject, Injectable, Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import {
  AuthSessionRevokeReason,
  Prisma,
  UserStatus,
} from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AUTH_PUBLIC_USER_SELECT,
  REFRESH_TOKEN_TTL_SECONDS,
} from './auth.constants';
import { AUTH_CONFIG, AuthConfig } from './auth.config';
import { Clock } from './clock';
import { refreshTokenExpiresAt } from './session-policy';
import { RefreshTokenPayload, TokenService } from './token.service';
import { runWithSingleRetry } from './transaction-retry';

type PublicUser = Prisma.UserGetPayload<{
  select: typeof AUTH_PUBLIC_USER_SELECT;
}>;

export interface RotatedSession {
  sessionId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionExpiresAt: Date;
  user: PublicUser;
}

export type RotateResult =
  | { ok: true; rotated: RotatedSession }
  | {
      ok: false;
      reason:
        | 'INVALID_TOKEN'
        | 'SESSION_ENDED'
        | 'EMAIL_NOT_VERIFIED'
        | 'REUSE_DETECTED'
        | 'INVARIANT_VIOLATION';
    }
  | { ok: false; reason: 'ALREADY_ROTATED'; retryAfterMs: number }
  | { ok: false; reason: 'ACCOUNT_NOT_USABLE'; status: UserStatus };

type Rejection = Extract<RotateResult, { ok: false }>;

export const REFRESH_RETRY_AFTER_MS = 1000;

/** Tập giá trị cố định của trường `check` trong log invariant. */
export type InvariantCheck =
  | 'claim_zero_but_claimable'
  | 'claim_one_readback_inconsistent'
  | 'row_scope_mismatch'
  | 'ancestor_missing'
  | 'ancestor_scope_mismatch'
  | 'user_missing';

interface LogEvent {
  level: 'log' | 'warn' | 'error';
  payload: Record<string, unknown>;
}

/** Kết thúc có chủ đích bằng COMMIT (reuse, tài khoản bị khóa). */
interface Outcome {
  result: RotateResult;
  event?: LogEvent;
}

/** Ném trong callback để Prisma rollback; được bắt ngay bên ngoài `$transaction`. */
class RotationRejected extends Error {
  constructor(
    readonly result: Rejection,
    readonly event?: LogEvent,
  ) {
    super(`rotation rejected: ${result.reason}`);
  }
}

interface RotationContext {
  jti: string;
  userId: string;
  sessionId: string;
  tokenHash: string;
}

const TOKEN_READ_SELECT = {
  id: true,
  userId: true,
  sessionId: true,
  parentId: true,
  tokenHash: true,
  usedAt: true,
  revokedAt: true,
  expiresAt: true,
} satisfies Prisma.RefreshTokenSelect;

type TokenRow = Prisma.RefreshTokenGetPayload<{
  select: typeof TOKEN_READ_SELECT;
}>;

interface SessionRow {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

@Injectable()
export class SessionRotationService {
  private readonly logger = new Logger(SessionRotationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  async rotate(input: { refreshToken: string }): Promise<RotateResult> {
    // [1] Ngoài transaction, không chạm database.
    const payload = this.verify(input.refreshToken);
    if (payload === null) {
      return invalidToken();
    }

    // [2] Ngoài transaction, đọc thường (không khóa). CHỈ để biết khóa phiên nào;
    // không phân loại used_at / revoked_at / expires_at ở đây. Dữ liệu cuối cùng
    // luôn là dòng đọc lại dưới khóa phiên.
    const tokenHash = this.tokens.hashToken(input.refreshToken);
    const pre = await this.prisma.refreshToken.findUnique({
      where: { id: payload.jti },
      select: { userId: true, sessionId: true, tokenHash: true },
    });
    if (
      pre === null ||
      pre.sessionId === null ||
      pre.tokenHash !== tokenHash ||
      pre.userId !== payload.sub
    ) {
      return invalidToken();
    }
    const ctx: RotationContext = {
      jti: payload.jti,
      userId: payload.sub,
      sessionId: pre.sessionId,
      tokenHash,
    };

    // [3] Một transaction duy nhất; thử lại đúng một lần với deadlock
    // Không truyền tùy chọn: giữ timeout mặc định (Q11).
    let outcome: Outcome;
    try {
      outcome = await runWithSingleRetry(
        () => this.prisma.$transaction((tx) => this.run(tx, ctx)),
        () =>
          this.logger.warn(
            'Transaction xoay refresh token bị xung đột, thử lại một lần',
          ),
      );
    } catch (error) {
      if (error instanceof RotationRejected) {
        outcome = { result: error.result, event: error.event };
      } else {
        throw error;
      }
    }

    // [4] Ghi log SAU khi transaction đã commit hoặc rollback xong
    if (outcome.event) {
      this.logger[outcome.event.level](outcome.event.payload);
    }
    return outcome.result;
  }

  /** `null` = token không hợp lệ về mặt xác thực; lỗi khác (vd. thiếu secret) ném ra */
  private verify(token: string): RefreshTokenPayload | null {
    try {
      const payload = this.tokens.verifyRefreshToken(token);
      if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string') {
        return null;
      }
      return payload;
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

  private async run(
    tx: Prisma.TransactionClient,
    ctx: RotationContext,
  ): Promise<Outcome> {
    // Khóa phiên: câu lệnh ĐẦU TIÊN. Request đến sau phải chờ ở đây.
    const locked = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM auth_sessions WHERE id = ${ctx.sessionId} AND user_id = ${ctx.userId} FOR UPDATE`,
    );
    if (locked.length === 0) {
      throw reject({ ok: false, reason: 'SESSION_ENDED' });
    }

    // MỘT `now` duy nhất, lấy SAU khi đã có khóa. Dùng cho mọi so sánh thời
    // gian, mọi mốc ghi và thu hồi. Thời gian chờ khóa không phải bằng chứng reuse.
    const now = this.clock.now();

    // Phiên còn sống?
    const session: SessionRow | null = await tx.authSession.findUnique({
      where: { id: ctx.sessionId },
      select: { id: true, userId: true, expiresAt: true, revokedAt: true },
    });
    if (
      session === null ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= now.getTime()
    ) {
      throw reject({ ok: false, reason: 'SESSION_ENDED' });
    }
    if (session.userId !== ctx.userId) {
      throw this.invariant('row_scope_mismatch', ctx);
    }

    // Claim nguyên tử bằng UPDATE có điều kiện: `count` là kết quả giành quyền.
    const claim = await tx.refreshToken.updateMany({
      where: {
        id: ctx.jti,
        userId: ctx.userId,
        sessionId: ctx.sessionId,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });

    // Đọc lại dòng token (vẫn giữ khóa phiên): nguồn dữ liệu DUY NHẤT cho phần còn lại.
    const row = await tx.refreshToken.findUnique({
      where: { id: ctx.jti },
      select: TOKEN_READ_SELECT,
    });

    if (claim.count === 0) {
      return this.classifyLostClaim(tx, ctx, row, now);
    }

    // Claim thành công: dòng đọc lại phải nhất quán với chính điều vừa làm.
    if (
      row === null ||
      row.revokedAt !== null ||
      row.usedAt === null ||
      row.usedAt.getTime() !== now.getTime() ||
      row.tokenHash !== ctx.tokenHash
    ) {
      throw this.invariant('claim_one_readback_inconsistent', ctx);
    }
    const claimed = row;

    // DB chưa chặn token con khác phiên/user với cha (known gap), service chặn.
    if (
      claimed.sessionId !== ctx.sessionId ||
      claimed.userId !== session.userId ||
      claimed.userId !== ctx.userId
    ) {
      throw this.invariant('row_scope_mismatch', ctx);
    }
    if (claimed.parentId !== null) {
      const parent = await tx.refreshToken.findUnique({
        where: { id: claimed.parentId },
        select: { id: true, userId: true, sessionId: true },
      });
      if (parent === null) {
        throw this.invariant('ancestor_missing', ctx);
      }
      if (
        parent.sessionId !== claimed.sessionId ||
        parent.userId !== claimed.userId
      ) {
        throw this.invariant('ancestor_scope_mismatch', ctx);
      }
    }

    // User: chỉ đọc, không khóa
    const user = await tx.user.findUnique({
      where: { id: ctx.userId },
      select: AUTH_PUBLIC_USER_SELECT,
    });
    if (user === null) {
      throw this.invariant('user_missing', ctx);
    }
    if (user.status !== UserStatus.ACTIVE) {
      // Thu hồi trong CHÍNH transaction đang giữ khóa rồi COMMIT (kể cả claim).
      await this.revokeSession(
        tx,
        ctx.sessionId,
        now,
        AuthSessionRevokeReason.ACCOUNT_DISABLED,
      );
      return {
        result: {
          ok: false,
          reason: 'ACCOUNT_NOT_USABLE',
          status: user.status,
        },
        event: {
          level: 'warn',
          payload: {
            event: 'auth.refresh.account_disabled',
            session_id: ctx.sessionId,
            user_id: ctx.userId,
            status: user.status,
          },
        },
      };
    }
    if (user.emailVerifiedAt === null) {
      // Chỉ từ chối: rollback (claim bị hủy), KHÔNG thu hồi phiên
      throw reject({ ok: false, reason: 'EMAIL_NOT_VERIFIED' });
    }

    // Chỉ khi mọi kiểm tra đã đạt
    await tx.authSession.update({
      where: { id: ctx.sessionId },
      data: { lastUsedAt: now },
      select: { id: true },
    });

    // Token con: dữ liệu lấy từ dòng đọc lại sau claim
    const childId = this.tokens.newId();
    const refreshExpiresAt = refreshTokenExpiresAt(
      now,
      session.expiresAt,
      REFRESH_TOKEN_TTL_SECONDS,
    );
    const refreshToken = this.tokens.signRefreshTokenUntil(
      claimed.userId,
      childId,
      refreshExpiresAt,
    );
    await tx.refreshToken.create({
      data: {
        id: childId,
        userId: claimed.userId,
        sessionId: claimed.sessionId,
        parentId: claimed.id,
        tokenHash: this.tokens.hashToken(refreshToken),
        expiresAt: refreshExpiresAt,
        createdAt: now,
      },
      select: { id: true },
    });

    return {
      result: {
        ok: true,
        rotated: {
          sessionId: ctx.sessionId,
          refreshToken,
          refreshExpiresAt,
          sessionExpiresAt: session.expiresAt,
          user,
        },
      },
    };
  }

  /**
   * Claim `count = 0`: phân loại theo dòng đọc lại, bằng CÙNG `now`
   * Mọi tổ hợp trạng thái có đúng một kết quả
   */
  private async classifyLostClaim(
    tx: Prisma.TransactionClient,
    ctx: RotationContext,
    row: TokenRow | null,
    now: Date,
  ): Promise<Outcome> {
    // Token biến mất giữa lúc đọc trước và lúc khóa: token không tồn tại
    if (row === null) {
      throw reject({ ok: false, reason: 'INVALID_TOKEN' });
    }
    // Dòng không thuộc phiên/user đã khóa
    if (row.sessionId !== ctx.sessionId || row.userId !== ctx.userId) {
      throw this.invariant('row_scope_mismatch', ctx);
    }
    // Đã thu hồi hoặc hết hạn
    if (row.revokedAt !== null || row.expiresAt.getTime() <= now.getTime()) {
      throw reject({ ok: false, reason: 'SESSION_ENDED' });
    }
    // Mọi vị từ của câu claim đều đúng mà claim không cập nhật dòng nào: không
    // biết nguyên nhân, KHÔNG coi là reuse, KHÔNG thu hồi
    if (row.usedAt === null) {
      throw this.invariant('claim_zero_but_claimable', ctx, {
        used_at_null: true,
        revoked_at_null: true,
        expired: false,
      });
    }

    const ageMs = now.getTime() - row.usedAt.getTime();
    const graceMs = this.config.session.refreshReuseGraceSeconds * 1000;
    const child = await tx.refreshToken.findUnique({
      where: { parentId: row.id },
      select: { usedAt: true },
    });
    const fields = {
      session_id: ctx.sessionId,
      user_id: ctx.userId,
      age_seconds: ageMs / 1000,
      child_used: child === null ? null : child.usedAt !== null,
    };

    // Trong ân hạn (tuổi âm tính là trong ân hạn). Ân hạn = 0 thì không bao giờ
    if (graceMs > 0 && ageMs <= graceMs) {
      throw reject(
        {
          ok: false,
          reason: 'ALREADY_ROTATED',
          retryAfterMs: REFRESH_RETRY_AFTER_MS,
        },
        {
          level: 'log',
          payload: { event: 'auth.refresh.already_rotated', ...fields },
        },
      );
    }

    // Reuse: thu hồi trong CHÍNH transaction đang giữ khóa, rồi COMMIT. Nếu câu
    // thu hồi lỗi thì cả transaction lỗi và KHÔNG bao giờ trả REUSE_DETECTED
    await this.revokeSession(
      tx,
      ctx.sessionId,
      now,
      AuthSessionRevokeReason.REUSE_DETECTED,
    );
    return {
      result: { ok: false, reason: 'REUSE_DETECTED' },
      event: {
        level: 'warn',
        payload: { event: 'auth.refresh.reuse_detected', ...fields },
      },
    };
  }

  /**
   * Thu hồi một phiên: hai câu theo thứ tự, cùng transaction, khi còn giữ khóa phiên
   * `auth_sessions` ghi CẢ `revoked_at` và `revoked_reason` (CHECK cặp trong DB)
   * `refresh_tokens` chỉ có `revoked_at` (bảng này không có `revoked_reason`)
   */
  private async revokeSession(
    tx: Prisma.TransactionClient,
    sessionId: string,
    now: Date,
    reason: AuthSessionRevokeReason,
  ): Promise<void> {
    await tx.authSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
    await tx.refreshToken.updateMany({
      where: { sessionId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /**
   * Lỗi bất biến nội bộ: rollback, không thu hồi, không thử lại. Log `error` ghi
   * SAU rollback; không chứa token, hash, jti hay IP
   */
  private invariant(
    check: InvariantCheck,
    ctx: RotationContext,
    extra: Record<string, unknown> = {},
  ): RotationRejected {
    return new RotationRejected(
      { ok: false, reason: 'INVARIANT_VIOLATION' },
      {
        level: 'error',
        payload: {
          event: 'auth.refresh.invariant_violation',
          check,
          session_id: ctx.sessionId,
          user_id: ctx.userId,
          ...extra,
        },
      },
    );
  }
}

function invalidToken(): Rejection {
  return { ok: false, reason: 'INVALID_TOKEN' };
}

function reject(result: Rejection, event?: LogEvent): RotationRejected {
  return new RotationRejected(result, event);
}
