import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import * as jwt from 'jsonwebtoken';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from './auth.constants';

export type AccessTokenPayload = {
  sub: string;
  /** Id của AuthSession*/
  sid?: string;
  typ: 'access';
};

export type RefreshTokenPayload = {
  sub: string;
  jti: string;
  typ: 'refresh';
};

@Injectable()
export class TokenService {
  signAccessToken(userId: string, sessionId: string): string {
    const payload: AccessTokenPayload = {
      sub: userId,
      sid: sessionId,
      typ: 'access',
    };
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
    // Ghim HS256 (R-20): header của token không được quyết định thuật toán.
    // Không đòi `sid`: token cấp trước khi có phiên vẫn dùng được tới khi hết hạn.
    const payload = jwt.verify(token, this.accessSecret, {
      algorithms: ['HS256'],
    }) as AccessTokenPayload;
    if (payload.typ !== 'access' || !payload.sub) {
      throw new Error('Invalid access token');
    }
    return payload;
  }

  verifyRefreshToken(token: string): RefreshTokenPayload {
    // Ghim HS256: không để header của token quyết định thuật toán xác minh.
    const payload = jwt.verify(token, this.refreshSecret, {
      algorithms: ['HS256'],
    }) as RefreshTokenPayload;
    if (payload.typ !== 'refresh' || !payload.sub || !payload.jti) {
      throw new Error('Invalid refresh token');
    }
    return payload;
  }

  /**
   * Chỉ dùng cho logout: kiểm tra chữ ký (HS256) nhưng KHÔNG xét `exp`, để người
   * dùng có cookie đã hết hạn vẫn đăng xuất được (V2 §11.4). Không dùng
   * `jwt.decode`: chữ ký vẫn phải đúng.
   */
  verifyRefreshTokenIgnoringExpiry(token: string): RefreshTokenPayload {
    const payload = jwt.verify(token, this.refreshSecret, {
      algorithms: ['HS256'],
      ignoreExpiration: true,
    }) as RefreshTokenPayload;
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
