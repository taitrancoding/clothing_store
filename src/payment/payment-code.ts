import { randomBytes } from 'node:crypto';
import { Prisma } from '../../generated/prisma';

/** Crockford base32: bỏ I, L, O, U để khách gõ tay không nhầm. */
export const PAYMENT_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PAYMENT_CODE_PREFIX = 'SP';
export const PAYMENT_CODE_RANDOM_LENGTH = 12;
export const PAYMENT_CODE_PATTERN = /^SP[0-9A-HJKMNP-TV-Z]{12}$/;

/** Số lần chạy lại cả transaction tạo Payment khi mã mới trùng mã đã có. */
export const PAYMENT_CODE_MAX_ATTEMPTS = 3;

/** Unique index của `Payment.paymentCode` (migration 20261126103810_add_bank_account_and_shop_payout). */
export const PAYMENT_CODE_UNIQUE_INDEX = 'Payment_payment_code_key';
const PAYMENT_CODE_COLUMN = 'payment_code';

export function generatePaymentCode(
  random: (size: number) => Uint8Array = randomBytes,
): string {
  const bytes = random(PAYMENT_CODE_RANDOM_LENGTH);
  if (bytes.length !== PAYMENT_CODE_RANDOM_LENGTH) {
    throw new Error('Nguồn ngẫu nhiên trả sai số byte');
  }
  let suffix = '';
  // 256 chia hết cho 32 nên `byte & 31` cho mỗi ký tự xác suất như nhau.
  for (const byte of bytes) {
    suffix += PAYMENT_CODE_ALPHABET[byte & 31];
  }
  return PAYMENT_CODE_PREFIX + suffix;
}

export function isPaymentCode(value: string): boolean {
  return PAYMENT_CODE_PATTERN.test(value);
}

interface UniqueViolationCause {
  kind?: unknown;
  constraint?: { index?: unknown; fields?: unknown };
}

/**
 * Chỉ đúng khi P2002 nằm trên unique index của `paymentCode`.
 *
 * Với `@prisma/adapter-pg`, Prisma 7 không điền `meta.target`; tên index hoặc cột nằm trong
 * `meta.driverAdapterError.cause.constraint`.
 */
export function isPaymentCodeUniqueViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002' ||
    error.meta?.modelName !== 'Payment'
  ) {
    return false;
  }
  const driverError = error.meta.driverAdapterError as
    { cause?: UniqueViolationCause } | undefined;
  const cause = driverError?.cause;
  if (cause?.kind !== 'UniqueConstraintViolation') {
    return false;
  }
  const { index, fields } = cause.constraint ?? {};
  if (index !== undefined) {
    return index === PAYMENT_CODE_UNIQUE_INDEX;
  }
  return (
    Array.isArray(fields) &&
    fields.length === 1 &&
    fields[0] === PAYMENT_CODE_COLUMN
  );
}
