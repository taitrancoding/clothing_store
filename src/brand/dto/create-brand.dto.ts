import { IsNotEmpty, IsOptional, IsString, IsUrl } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateBrandDto {
  @ApiProperty({ example: 'Nike', description: 'Tên thương hiệu' })
  @IsNotEmpty({ message: 'Tên thương hiệu không được để trống' })
  @IsString()
  name: string;

  @ApiPropertyOptional({
    example: 'Thương hiệu thể thao hàng đầu thế giới',
    description: 'Nô tả thương hiệu',
  })
  @IsOptional()
  @IsString()
  description: string;

  @IsString()
  @IsOptional()
  @IsUrl({}, { message: 'Logo phải là một đường đẫn URL hợp lệ' })
  logo?: string;
}
