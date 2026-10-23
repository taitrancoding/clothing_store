import { Injectable } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { AuthOtpPurpose } from '../../generated/prisma';

@Injectable()
export class OtpService {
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

  private get pepper(): string {
    return (
      process.env.OTP_PEPPER ||
      process.env.JWT_ACCESS_SECRET ||
      'otp-dev-pepper'
    );
  }
}
