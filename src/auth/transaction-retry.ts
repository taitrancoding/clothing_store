/**
 * Mã lỗi deadlock / xung đột ghi: thử lại đúng một lần (TX-4).
 * Prisma/adapter có thể đặt mã ở nhiều chỗ nên kiểm tra cả bốn vị trí.
 */
export function isRetryableTransactionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidates: unknown[] = [];
  const e = error as {
    code?: unknown;
    meta?: { code?: unknown };
    cause?: { code?: unknown; originalCode?: unknown };
  };
  candidates.push(e.code, e.meta?.code, e.cause?.code, e.cause?.originalCode);
  return candidates.some((code) => code === 'P2034' || code === '40P01');
}

/**
 * Chạy `attempt`; nếu lỗi là deadlock / xung đột ghi thì gọi `onRetry` rồi chạy
 * lại ĐÚNG MỘT lần. Lần hai lỗi (bất kể loại lỗi) thì ném ra, không thử lần ba.
 * Lỗi khác ném ngay. `attempt` phải tự dựng lại toàn bộ trạng thái của lần chạy
 * (vd. gọi `prisma.$transaction(work)` mới) vì lần chạy trước đã bị rollback.
 */
export async function runWithSingleRetry<T>(
  attempt: () => Promise<T>,
  onRetry: () => void,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isRetryableTransactionError(error)) {
      throw error;
    }
    onRetry();
    return await attempt();
  }
}
