import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateCategoryDto {
  @ApiProperty({ example: 'Áo Nam', description: 'Tên danh mục sản phẩm' })
  @IsNotEmpty({ message: 'Tên danh mục không được để trống' })
  @IsString()
  name: string;

  @ApiPropertyOptional({
    example: 'Các mẫu áo thời trang nam cao cấp ',
    description: 'Mô tả danh mục',
  })
  @IsOptional()
  @IsString()
  description?: string;
}
