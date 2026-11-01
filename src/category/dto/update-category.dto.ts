import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateCategoryDto {
  @ApiPropertyOptional({
    example: 'Áo nam',
    description: 'Tên danh mục sản phẩm',
  })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'Mô tả mới', description: 'Mô tả danh mục' })
  @IsOptional()
  @IsString()
  description?: string;
}
