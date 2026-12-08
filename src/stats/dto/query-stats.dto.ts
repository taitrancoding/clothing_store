import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { isCalendarDate } from '../stats-period';

@ValidatorConstraint({ name: 'isCalendarDate' })
class IsCalendarDate implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isCalendarDate(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} phải là ngày hợp lệ dạng YYYY-MM-DD`;
  }
}

@ValidatorConstraint({ name: 'fromNotAfterTo' })
class FromNotAfterTo implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const { from, to } = args.object as QueryStatsDto;
    // Thiếu một trong hai hoặc sai định dạng: để IsCalendarDate / bước resolve xử lý.
    if (!isCalendarDate(from) || !isCalendarDate(to)) return true;
    return from <= to;
  }

  defaultMessage(): string {
    return 'from không được sau to';
  }
}

/**
 * Query chung của GET /admin/stats và GET /seller/stats. ValidationPipe toàn cục
 * (whitelist + forbidNonWhitelisted) kiểm tra DTO này: tham số không khai báo (shopId,
 * userId...) bị trả 400, nên client không thể tự chọn phạm vi dữ liệu.
 */
export class QueryStatsDto {
  @ApiPropertyOptional({
    description:
      'Ngày bắt đầu (YYYY-MM-DD, giờ Việt Nam, tính từ 00:00). Mặc định: 29 ngày trước hôm nay nếu không truyền cả to.',
    example: '2026-11-09',
  })
  @IsOptional()
  @Validate(IsCalendarDate)
  from?: string;

  @ApiPropertyOptional({
    description:
      'Ngày kết thúc (YYYY-MM-DD, giờ Việt Nam, lấy trọn ngày). Mặc định: hôm nay.',
    example: '2026-12-08',
  })
  @IsOptional()
  @Validate(IsCalendarDate)
  @Validate(FromNotAfterTo)
  to?: string;
}
