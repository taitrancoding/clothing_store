import { Injectable } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { AuthOtpPurpose, Prisma } from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { OTP_MAX_ATTEMPTS } from './auth.constants';
import { Clock } from './clock';

/** Bằng chứng một mã OTP đã qua `checkCode`; đưa vào `consumeWithin`. */
export interface VerifiedOtp {
  otpId: string;
  userId: string;
  purpose: AuthOtpPurpose;
}

export type OtpCheckFailureReason =
  'NO_ACTIVE_OTP' | 'NOT_USABLE' | 'CODE_MISMATCH';

export type OtpCheckResult =
  | { ok: true; verified: VerifiedOtp }
  | { ok: false; reason: OtpCheckFailureReason };
export interface OtpConsumeClient {
  authOtp: {
    updateMany(
      args: Prisma.AuthOtpUpdateManyArgs,
    ): Promise<Prisma.BatchPayload>;
  };
}

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  generateCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  hashCode(userId: string, purpose: AuthOtpPurpose, code: string): string {
    return createHash('sha256')
      .update(`${purpose}:${userId}:${code}:${this.pepper}`)
      .digest('hex');
  }

  matches(
    userId: string,
    purpose: AuthOtpPurpose,
    code: string,
    codeHash: string,
  ): boolean {
    const actual = this.hashCode(userId, purpose, code);
    const a = Buffer.from(actual);
    const b = Buffer.from(codeHash);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async checkCode(input: {
    userId: string;
    purpose: AuthOtpPurpose;
    code: string;
  }): Promise<OtpCheckResult> {
    const { userId, purpose, code } = input;

    const latest = await this.prisma.authOtp.findFirst({
      where: { userId, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeHash: true },
    });
    if (!latest) {
      return { ok: false, reason: 'NO_ACTIVE_OTP' };
    }

    const counted = await this.prisma.authOtp.updateMany({
      where: {
        id: latest.id,
        consumedAt: null,
        expiresAt: { gt: this.clock.now() },
        attemptCount: { lt: OTP_MAX_ATTEMPTS },
      },
      data: { attemptCount: { increment: 1 } },
    });
    if (counted.count !== 1) {
      return { ok: false, reason: 'NOT_USABLE' };
    }

    if (!this.matches(userId, purpose, code, latest.codeHash)) {
      return { ok: false, reason: 'CODE_MISMATCH' };
    }
    return { ok: true, verified: { otpId: latest.id, userId, purpose } };
  }

  async consumeWithin(
    tx: OtpConsumeClient,
    verified: VerifiedOtp,
  ): Promise<boolean> {
    const now = this.clock.now();
    const consumed = await tx.authOtp.updateMany({
      where: {
        id: verified.otpId,
        userId: verified.userId,
        purpose: verified.purpose,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    });
    return consumed.count === 1;
  }

  private get pepper(): string {
    return (
      process.env.OTP_PEPPER ||
      process.env.JWT_ACCESS_SECRET ||
      'otp-dev-pepper'
    );
  }
}
