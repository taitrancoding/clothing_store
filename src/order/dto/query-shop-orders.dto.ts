import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { OrderStatus } from '../../../generated/prisma';

export const SHOP_ORDERS_DEFAULT_PAGE = 1;
export const SHOP_ORDERS_DEFAULT_LIMIT = 10;
export const SHOP_ORDERS_MAX_LIMIT = 50;
export const SHOP_ORDERS_MAX_PAGE = 100_000;

function toStrictInt({ value }: { value: unknown }): number {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

export class QueryShopOrdersDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: SHOP_ORDERS_MAX_PAGE,
    default: SHOP_ORDERS_DEFAULT_PAGE,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'page phải là số nguyên dương' })
  @Min(1, { message: 'page phải lớn hơn hoặc bằng 1' })
  @Max(SHOP_ORDERS_MAX_PAGE, {
    message: `page không được lớn hơn ${SHOP_ORDERS_MAX_PAGE}`,
  })
  page: number = SHOP_ORDERS_DEFAULT_PAGE;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: SHOP_ORDERS_MAX_LIMIT,
    default: SHOP_ORDERS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'limit phải là số nguyên dương' })
  @Min(1, { message: 'limit phải lớn hơn hoặc bằng 1' })
  @Max(SHOP_ORDERS_MAX_LIMIT, {
    message: `limit không được lớn hơn ${SHOP_ORDERS_MAX_LIMIT}`,
  })
  limit: number = SHOP_ORDERS_DEFAULT_LIMIT;

  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus, { message: 'Trạng thái đơn hàng không hợp lệ' })
  status?: OrderStatus;
}
