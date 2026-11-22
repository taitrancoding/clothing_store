import { HttpException, HttpStatus } from '@nestjs/common';

export const AUTH_SESSION_ENDED_CODE = 'AUTH_SESSION_ENDED';
export const REFRESH_ALREADY_ROTATED_CODE = 'REFRESH_ALREADY_ROTATED';
export const ACCOUNT_NOT_USABLE_CODE = 'ACCOUNT_NOT_USABLE';
export const EMAIL_NOT_VERIFIED_CODE = 'EMAIL_NOT_VERIFIED';

export interface AuthSessionErrorActions {
  clearCookie: boolean;
  retryAfterMs?: number;
}

export class AuthSessionError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    errorName: string,
    readonly actions: AuthSessionErrorActions,
  ) {
    super(
      {
        statusCode: status,
        code,
        message,
        error: errorName,
        ...(actions.retryAfterMs !== undefined
          ? { retryAfterMs: actions.retryAfterMs }
          : {}),
      },
      status,
    );
  }
}

/** 401: phiên đã kết thúc. Không nói lý do (không có token / sai / hết hạn / thu hồi / reuse). */
export function authSessionEnded(): AuthSessionError {
  return new AuthSessionError(
    HttpStatus.UNAUTHORIZED,
    AUTH_SESSION_ENDED_CODE,
    'Session has ended. Please sign in again',
    'Unauthorized',
    { clearCookie: true },
  );
}

/** 409: token vừa được request khác xoay trong ân hạn. Giữ cookie, không thu hồi. */
export function refreshAlreadyRotated(retryAfterMs: number): AuthSessionError {
  return new AuthSessionError(
    HttpStatus.CONFLICT,
    REFRESH_ALREADY_ROTATED_CODE,
    'Refresh token was just rotated by another request. Retry shortly',
    'Conflict',
    { clearCookie: false, retryAfterMs },
  );
}

export function accountNotUsableOnRefresh(): AuthSessionError {
  return new AuthSessionError(
    HttpStatus.FORBIDDEN,
    ACCOUNT_NOT_USABLE_CODE,
    'Account is not active',
    'Forbidden',
    { clearCookie: true },
  );
}

export function emailNotVerifiedOnRefresh(): AuthSessionError {
  return new AuthSessionError(
    HttpStatus.FORBIDDEN,
    EMAIL_NOT_VERIFIED_CODE,
    'Email is not verified',
    'Forbidden',
    { clearCookie: true },
  );
}
