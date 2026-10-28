import { Prisma } from '../../generated/prisma';

export const AUTH_USER_SELECT = {
  id: true,
  email: true,
  passwordHash: true,
  fullName: true,
  phone: true,
  status: true,
  roles: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export const AUTH_PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  status: true,
  roles: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export const ACCESS_TOKEN_TTL_SECONDS = 4 * 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 1 * 24 * 60 * 60;
export const OTP_TTL_SECONDS = 1 * 60;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_ATTEMPTS = 5;
export const BCRYPT_ROUNDS = 12;

/** bcrypt hash of a dummy string so login compares even when the email is missing. */
export const LOGIN_DUMMY_PASSWORD_HASH =
  '$2b$10$gdxzxddbZtUQKFguzo5mTe/mNt1mCaAO2QfND.OdymY6nrN2yBWHm';

export const GENERIC_CREDENTIALS_MESSAGE = 'Invalid email or password';
export const GENERIC_OTP_MESSAGE = 'Invalid or expired code';
export const GENERIC_FORGOT_MESSAGE =
  'If an account exists for that email, a reset code has been sent';
export const GENERIC_RESEND_MESSAGE =
  'If an account exists for that email, a verification code has been sent';
