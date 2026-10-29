import { PartialType, OmitType } from '@nestjs/mapped-types';
import {
  CreateProductDto,
  CreateProductImageDto,
  CreateVariantDto,
} from './create-product.dto';
import { IsArray, IsOptional, ValidateNested, IsUUID } from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateVariantDto extends PartialType(CreateVariantDto) {
  @IsUUID('4', {
    message:
      'ID của biến thể phải là UUID hợp lệ nếu bạn muốn cập nhật biến thể cũ',
  })
  @IsOptional()
  id?: string;
}

export class UpdateProductImageDto extends PartialType(CreateProductImageDto) {
  @IsUUID('4', { message: 'ID của hình ảnh phải là UUID hợp lệ ' })
  @IsOptional()
  id?: string;
}

export class UpdateProductDto extends PartialType(
  OmitType(CreateProductDto, ['variants', 'images'] as const),
) {
  @IsArray({ message: 'Danh sách biến thể là 1 mảng' })
  @ValidateNested({ each: true })
  @Type(() => UpdateVariantDto)
  @IsOptional()
  variants?: UpdateVariantDto[];

  @IsArray({ message: 'Danh sách hình ảnh phải là 1 mảng' })
  @ValidateNested({ each: true })
  @Type(() => UpdateProductImageDto)
  @IsOptional()
  images?: UpdateProductImageDto[];
}
