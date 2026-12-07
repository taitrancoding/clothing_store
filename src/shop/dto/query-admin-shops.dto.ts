import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ShopStatus } from '../../../generated/prisma';

export const ADMIN_SHOPS_DEFAULT_PAGE = 1;
export const ADMIN_SHOPS_DEFAULT_LIMIT = 10;
export const ADMIN_SHOPS_MAX_LIMIT = 50;
export const ADMIN_SHOPS_MAX_PAGE = 100_000;
export const ADMIN_SHOPS_SEARCH_MAX_LENGTH = 100;

/** Chỉ nhận chuỗi toàn chữ số ("1", "20"); "1.5", "1e1", "-1", " 2", mảng... thành NaN để @IsInt từ chối. */
function toStrictInt({ value }: { value: unknown }): number {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

/** Cắt khoảng trắng hai đầu; chuỗi rỗng sau khi cắt coi như không tìm kiếm. Mảng giữ nguyên để @IsString từ chối. */
function trimToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export class QueryAdminShopsDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_SHOPS_MAX_PAGE,
    default: ADMIN_SHOPS_DEFAULT_PAGE,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'page phải là số nguyên dương' })
  @Min(1, { message: 'page phải lớn hơn hoặc bằng 1' })
  @Max(ADMIN_SHOPS_MAX_PAGE, {
    message: `page không được lớn hơn ${ADMIN_SHOPS_MAX_PAGE}`,
  })
  page: number = ADMIN_SHOPS_DEFAULT_PAGE;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_SHOPS_MAX_LIMIT,
    default: ADMIN_SHOPS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'limit phải là số nguyên dương' })
  @Min(1, { message: 'limit phải lớn hơn hoặc bằng 1' })
  @Max(ADMIN_SHOPS_MAX_LIMIT, {
    message: `limit không được lớn hơn ${ADMIN_SHOPS_MAX_LIMIT}`,
  })
  limit: number = ADMIN_SHOPS_DEFAULT_LIMIT;

  @ApiPropertyOptional({ enum: ShopStatus })
  @IsOptional()
  @IsEnum(ShopStatus, {
    message: `status chỉ nhận: ${Object.values(ShopStatus).join(', ')}`,
  })
  status?: ShopStatus;

  @ApiPropertyOptional({
    description: 'Tìm theo tên cửa hàng (không phân biệt hoa thường)',
    maxLength: ADMIN_SHOPS_SEARCH_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(trimToUndefined)
  @IsString({ message: 'search phải là chuỗi' })
  @MaxLength(ADMIN_SHOPS_SEARCH_MAX_LENGTH, {
    message: `search tối đa ${ADMIN_SHOPS_SEARCH_MAX_LENGTH} ký tự`,
  })
  search?: string;
}
