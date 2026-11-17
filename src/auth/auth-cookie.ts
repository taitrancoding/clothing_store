import type { CookieOptions, Request, Response } from 'express';
import { AuthConfig } from './auth.config';

/** Thuộc tính chung. Không đặt Domain → cookie chỉ thuộc đúng host này. */
function baseCookieOptions(config: AuthConfig): CookieOptions {
  return {
    httpOnly: true, // JavaScript của trang không đọc được token
    secure: config.cookie.secure,
    sameSite: config.cookie.sameSite,
    path: config.cookie.path,
  };
}

export function setRefreshCookie(
  res: Response,
  config: AuthConfig,
  token: string,
  expiresAt: Date,
  now: Date,
): void {
  const remainingSeconds = Math.floor(
    (expiresAt.getTime() - now.getTime()) / 1000,
  );
  if (remainingSeconds <= 0) {
    throw new Error('Không thể đặt cookie cho một refresh token đã hết hạn');
  }

  res.cookie(config.cookie.name, token, {
    ...baseCookieOptions(config),
    maxAge: remainingSeconds * 1000,
  });
}

/** Xóa cookie refresh token ở trình duyệt. */
export function clearRefreshCookie(res: Response, config: AuthConfig): void {
  res.clearCookie(config.cookie.name, baseCookieOptions(config));
}

/**
 * Đọc refresh token từ cookie (cần middleware cookie-parser).
 * Trả về undefined khi không có cookie hoặc giá trị không phải chuỗi khác rỗng.
 */
export function readRefreshCookie(
  req: Request,
  config: AuthConfig,
): string | undefined {
  const cookies: unknown = req.cookies;
  if (typeof cookies !== 'object' || cookies === null) {
    return undefined;
  }
  const value: unknown = Reflect.get(cookies, config.cookie.name);
  return typeof value === 'string' && value !== '' ? value : undefined;
}
