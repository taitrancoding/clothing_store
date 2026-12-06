import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';

export const PRODUCTS_DEFAULT_PAGE = 1;
export const PRODUCTS_DEFAULT_LIMIT = 10;
export const PRODUCTS_MAX_LIMIT = 50;
export const PRODUCTS_MAX_PAGE = 100_000;
export const PRODUCT_SEARCH_MAX_LENGTH = 100;
export const PRODUCT_MAX_PRICE = 1_000_000_000;

export const PRODUCT_SORTS = ['newest', 'name_asc', 'name_desc'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];
export const PRODUCTS_DEFAULT_SORT: ProductSort = 'newest';

function toStrictInt({ value }: { value: unknown }): number {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

/** Cắt khoảng trắng hai đầu; chuỗi rỗng sau khi cắt coi như không tìm kiếm. Mảng giữ nguyên để @IsString từ chối. */
function trimToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

@ValidatorConstraint({ name: 'minPriceNotAboveMaxPrice' })
class MinPriceNotAboveMaxPrice implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const { minPrice, maxPrice } = args.object as QueryProductsDto;
    // Thiếu một trong hai, hoặc giá trị sai kiểu: để các validator khác báo lỗi.
    if (!Number.isInteger(minPrice) || !Number.isInteger(maxPrice)) return true;
    return minPrice <= maxPrice;
  }

  defaultMessage(): string {
    return 'minPrice không được lớn hơn maxPrice';
  }
}

/**
 * Query của GET /products. ValidationPipe toàn cục (whitelist + forbidNonWhitelisted)
 * kiểm tra DTO này, nên tham số không khai báo ở đây bị trả 400.
 */
export class QueryProductsDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: PRODUCTS_MAX_PAGE,
    default: PRODUCTS_DEFAULT_PAGE,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'page phải là số nguyên dương' })
  @Min(1, { message: 'page phải lớn hơn hoặc bằng 1' })
  @Max(PRODUCTS_MAX_PAGE, {
    message: `page không được lớn hơn ${PRODUCTS_MAX_PAGE}`,
  })
  page: number = PRODUCTS_DEFAULT_PAGE;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: PRODUCTS_MAX_LIMIT,
    default: PRODUCTS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'limit phải là số nguyên dương' })
  @Min(1, { message: 'limit phải lớn hơn hoặc bằng 1' })
  @Max(PRODUCTS_MAX_LIMIT, {
    message: `limit không được lớn hơn ${PRODUCTS_MAX_LIMIT}`,
  })
  limit: number = PRODUCTS_DEFAULT_LIMIT;

  @ApiPropertyOptional({
    description: 'Tìm theo tên sản phẩm (không phân biệt hoa thường)',
    maxLength: PRODUCT_SEARCH_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(trimToUndefined)
  @IsString({ message: 'search phải là chuỗi' })
  @MaxLength(PRODUCT_SEARCH_MAX_LENGTH, {
    message: `search tối đa ${PRODUCT_SEARCH_MAX_LENGTH} ký tự`,
  })
  search?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: 'categoryId không hợp lệ' })
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: 'brandId không hợp lệ' })
  brandId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: 'shopId không hợp lệ' })
  shopId?: string;

  @ApiPropertyOptional({
    description: 'Giá thấp nhất (VND, số nguyên) của một biến thể đang bán',
    minimum: 0,
    maximum: PRODUCT_MAX_PRICE,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'minPrice phải là số nguyên không âm (VND)' })
  @Min(0, { message: 'minPrice không được âm' })
  @Max(PRODUCT_MAX_PRICE, {
    message: `minPrice không được lớn hơn ${PRODUCT_MAX_PRICE}`,
  })
  minPrice?: number;

  @ApiPropertyOptional({
    description: 'Giá cao nhất (VND, số nguyên) của một biến thể đang bán',
    minimum: 0,
    maximum: PRODUCT_MAX_PRICE,
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt({ message: 'maxPrice phải là số nguyên không âm (VND)' })
  @Min(0, { message: 'maxPrice không được âm' })
  @Max(PRODUCT_MAX_PRICE, {
    message: `maxPrice không được lớn hơn ${PRODUCT_MAX_PRICE}`,
  })
  @Validate(MinPriceNotAboveMaxPrice)
  maxPrice?: number;

  @ApiPropertyOptional({ enum: PRODUCT_SORTS, default: PRODUCTS_DEFAULT_SORT })
  @IsOptional()
  @IsIn(PRODUCT_SORTS, {
    message: `sort chỉ nhận: ${PRODUCT_SORTS.join(', ')}`,
  })
  sort: ProductSort = PRODUCTS_DEFAULT_SORT;
}
