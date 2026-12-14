import { Type } from 'class-transformer';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  IsArray,
  ValidateNested,
  IsUUID,
  IsEnum,
  Max,
} from 'class-validator';
import { ProductStatus } from '../../../generated/prisma';
import { MAX_STOCK_PER_VARIANT } from '../../inventory/inventory.constants';

export class CreateVariantDto {
  @IsUUID('4', { message: 'Mã sizeId phải là định dạng UUID hợp lệ' })
  @IsNotEmpty({ message: 'Size không được để trống' })
  sizeId: string;

  @IsUUID('4', { message: 'Mã colorId phải là định dạng UUID hợp lệ' })
  @IsNotEmpty({ message: 'Màu sắc không được để trống' })
  colorId: string;

  @IsInt({ message: 'Giá tiền phải là số nguyên' })
  @Min(0, { message: 'Giá tiền không được nhỏ hơn 0' })
  price: number;

  @IsInt({ message: 'Số lượng tồn kho phải là số nguyên' })
  @Min(0, { message: 'Tồn kho không được âm' })
  // F4: cùng giới hạn với InventoryService (tạo sản phẩm và biến thể mới khi sửa sản phẩm).
  @Max(MAX_STOCK_PER_VARIANT, {
    message: `Tồn kho của một biến thể không được vượt quá ${MAX_STOCK_PER_VARIANT}`,
  })
  stock: number;
}

export class CreateProductImageDto {
  @IsString({ message: 'Đường dẫn ảnh phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'URL ảnh không được để trống' })
  url: string;

  @IsString({ message: 'Mô tả ảnh (alt) phải là chuỗi' })
  @IsOptional()
  alt?: string;

  @IsInt({ message: 'Thứ tự phải là số nguyên ' })
  @IsOptional()
  sortOrder?: number;

  @IsInt({ message: 'primarySlot phải là số nguyên' })
  @IsOptional()
  primarySlot?: number;
}

export class CreateProductDto {
  @IsString({ message: 'Tên sản phẩm phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Tên sản phẩm không được để trống' })
  name: string;

  @IsString({ message: 'Mô tả phải là chuỗi ký tự' })
  @IsOptional()
  description?: string;

  @IsInt({ message: 'Giá sản phẩm phải là số nguyên' })
  @Min(0, { message: 'Giá sản phẩm không được nhỏ hơn 0' })
  price: number;

  @IsUUID('4', { message: 'categrogyId phải là định dạng UUID hợp lệ' })
  @IsNotEmpty({ message: 'Danh mục sản phẩm không được để trống' })
  categoryId: string;

  @IsUUID('4', { message: 'brandId phải là định dạng UUID hợp lệ' })
  @IsNotEmpty({ message: 'Thương hiệu không được để trống' })
  brandId: string;

  // validate variants
  @IsArray({ message: 'Danh sách biến thể phải là 1 mảng' })
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto) //chuyển đổi kiểu dữ liệu tương ứng cho class con
  variants: CreateVariantDto[];

  // validate images
  @IsArray({ message: 'Danh sách hình ảnh phải là một mảng' })
  @ValidateNested({ each: true })
  @Type(() => CreateProductImageDto)
  @IsOptional()
  images?: CreateProductImageDto[];

  @IsEnum(ProductStatus, {
    message:
      'Trạng thái sản phẩm không hợp lệ (phải là: DRAFT, ACTIVE, hoặc ARCHIVED)',
  })
  @IsNotEmpty({ message: 'Trạng thái sản phẩm không được để trống' })
  status: ProductStatus;
}
