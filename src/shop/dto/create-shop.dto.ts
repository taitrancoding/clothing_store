import { IsString, IsOptional, IsNotEmpty, IsUrl } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateShopDto {
  @ApiProperty({
    example: 'Cửa hàng gia dụng',
    description: 'Đặt tên cửa hàng dộc quyền',
  })
  @IsNotEmpty({ message: 'Tên cửa hàng không được để trống' })
  @IsString({ message: 'Tên cửa hàng phải là chuỗi ký tự' })
  name: string;

  @ApiPropertyOptional({
    example: 'Chuyên cung cấp đồ chất lượng cao',
    description: 'Mô tả cửa hàng',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @IsString({ message: 'Logo phải nhất ' })
  @ApiPropertyOptional({
    example: '/uploads/shop-logo-1234.jpg',
    description: 'Đường dẫn logo cửa hàng',
  })
  @IsOptional()
  @IsUrl({}, { message: 'Logo cửa hàng phải là một URL hoặc đường dẫn hợp lệ' })
  logo?: string;
}
