import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateBrandDto {
  @ApiPropertyOptional({ example: 'Nike', description: 'Tên thương hiệu' })
  @IsString()
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({
    example: 'Mô tả mới',
    description: 'Mô tả thương hiệu',
  })
  @IsOptional()
  @IsString()
  desciption?: string;
}
