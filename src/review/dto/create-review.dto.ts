import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateReviewDto {
  @IsUUID('4', { message: 'productId phải là định dạng UUID hợp lệ' })
  productId: string;

  @IsOptional()
  @IsUUID('4', { message: 'orderId phải là định dạng UUID hợp lệ' })
  orderId?: string;

  @IsInt({ message: 'Điểm đánh giá (rating) phải là số nguyên' })
  @Min(1, { message: 'Điểm đánh giá tối thiểu là 1 sao' })
  @Max(5, { message: 'Điểm đánh giá tối đa là 5 sao' })
  rating: number;

  @IsOptional()
  @IsString({ message: 'Nội dung đánh giá phải là chuỗi ký tự' })
  @MaxLength(1000, { message: 'Nội dung đánh giá tối đa 1000 ký tự' })
  comment?: string;

  @IsOptional()
  @IsArray({ message: 'Danh sách ảnh phải là một mảng' })
  @ArrayMaxSize(5, { message: 'Tối đa 5 ảnh cho mỗi đánh giá' })
  @IsString({ each: true, message: 'Mỗi đường dẫn ảnh phải là chuỗi ký tự' })
  images?: string[];
}
