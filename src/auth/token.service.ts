import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import * as jwt from 'jsonwebtoken';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from './auth.constants';

export type AccessTokenPayload = {
  sub: string;
  typ: 'access';
};

export type RefreshTokenPayload = {
  sub: string;
  jti: string;
  typ: 'refresh';
};

@Injectable()
export class TokenService {
  signAccessToken(userId: string): string {
    const payload: AccessTokenPayload = { sub: userId, typ: 'access' };
    return jwt.sign(payload, this.accessSecret, {
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });
  }

  signRefreshToken(userId: string, jti: string): string {
    const payload: RefreshTokenPayload = { sub: userId, jti, typ: 'refresh' };
    return jwt.sign(payload, this.refreshSecret, {
      expiresIn: REFRESH_TOKEN_TTL_SECONDS,
    });
  }

  /**
   * Như signRefreshToken, nhưng `exp` của JWT bằng đúng hạn đã tính sẵn của
   * token trong DB (đã bị chặn bởi hạn phiên). Làm tròn xuống giây để JWT
   * không bao giờ sống lâu hơn `expiresAt`.
   */
  signRefreshTokenUntil(userId: string, jti: string, expiresAt: Date): string {
    const payload: RefreshTokenPayload & { exp: number } = {
      sub: userId,
      jti,
      typ: 'refresh',
      exp: Math.floor(expiresAt.getTime() / 1000),
    };
    return jwt.sign(payload, this.refreshSecret);
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    const payload = jwt.verify(token, this.accessSecret) as AccessTokenPayload;
    if (payload.typ !== 'access' || !payload.sub) {
      throw new Error('Invalid access token');
    }
    return payload;
  }

  verifyRefreshToken(token: string): RefreshTokenPayload {
    const payload = jwt.verify(
      token,
      this.refreshSecret,
    ) as RefreshTokenPayload;
    if (payload.typ !== 'refresh' || !payload.sub || !payload.jti) {
      throw new Error('Invalid refresh token');
    }
    return payload;
  }

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  newId(): string {
    return randomUUID();
  }

  private get accessSecret(): string {
    return requiredEnv('JWT_ACCESS_SECRET');
  }

  private get refreshSecret(): string {
    return requiredEnv('JWT_REFRESH_SECRET');
  }
}

//tránh lỗi quên cái env
function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}
