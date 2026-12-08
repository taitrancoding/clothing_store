import { BadRequestException } from '@nestjs/common';

/**
 * Khoảng thời gian thống kê. Ngày from/to là ngày theo giờ Việt Nam (Asia/Ho_Chi_Minh,
 * UTC+7 cố định, không có giờ mùa hè). Khoảng thời gian là nửa mở [startsAt, endsBefore):
 * startsAt = 00:00 ngày from, endsBefore = 00:00 ngày sau ngày to, nên trọn ngày `to`
 * được tính và không có bản ghi nào bị đếm hai lần ở biên.
 *
 * Mốc lọc: Order.createdAt (ngày đặt hàng). Schema không có thời điểm giao hàng.
 */
export const STATS_TIMEZONE = 'Asia/Ho_Chi_Minh';
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const STATS_DEFAULT_DAYS = 30;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" và là ngày có thật (2026-02-30 → false). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}

function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS;
  return new Date(time).toISOString().slice(0, 10);
}

/** Ngày hiện tại theo giờ Việt Nam. */
export function vnToday(now: Date): string {
  return new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/** 00:00 giờ Việt Nam của một ngày, dưới dạng thời điểm UTC. */
function vnStartOfDay(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - VN_OFFSET_MS);
}

export interface StatsPeriod {
  /** Ngày bắt đầu (giờ VN); null khi chỉ truyền `to` (không giới hạn đầu). */
  from: string | null;
  /** Ngày kết thúc (giờ VN), tính trọn ngày. */
  to: string;
  timezone: typeof STATS_TIMEZONE;
  startsAt: Date | null;
  endsBefore: Date;
}

/**
 * - Không truyền gì: 30 ngày gần nhất (29 ngày trước hôm nay → hết hôm nay).
 * - Chỉ from: from → hết hôm nay.
 * - Chỉ to: không giới hạn đầu → hết ngày to.
 * - from > to (kể cả khi to mặc định là hôm nay): 400.
 * Định dạng ngày đã được QueryStatsDto kiểm tra.
 */
export function resolveStatsPeriod(
  query: { from?: string; to?: string },
  now: Date,
): StatsPeriod {
  const today = vnToday(now);
  const to = query.to ?? today;
  const from =
    query.from ??
    (query.to === undefined ? addDays(today, -(STATS_DEFAULT_DAYS - 1)) : null);

  if (from !== null && from > to) {
    throw new BadRequestException(
      query.to === undefined
        ? 'from không được sau ngày hiện tại'
        : 'from không được sau to',
    );
  }

  return {
    from,
    to,
    timezone: STATS_TIMEZONE,
    startsAt: from === null ? null : vnStartOfDay(from),
    endsBefore: vnStartOfDay(addDays(to, 1)),
  };
}
