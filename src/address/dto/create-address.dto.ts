import { IsString, IsNotEmpty, IsOptional, IsBoolean } from 'class-validator';

export class CreateAddressDto {
  @IsString({ message: 'Tên người nhận phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Tên người nhận không được rỗng' })
  receiverName: string;

  @IsString()
  @IsNotEmpty({ message: 'Số điện thoại không được để trống' })
  phone: string;

  @IsString({ message: 'Địa chỉ phải là chuỗi' })
  @IsNotEmpty({ message: 'Địa chỉ không được rỗng' })
  line1: string;

  @IsString({ message: 'Phường/Xã phải là chuỗi' })
  @IsOptional()
  ward?: string;

  @IsString({ message: 'Quận/Huyện phải là chuỗi' })
  @IsOptional()
  district?: string;

  @IsString({ message: 'Tỉnh/Thành phố phải là chuỗi' })
  @IsOptional()
  province?: string;

  @IsString({ message: 'Mã bưu điện phải là chuỗi' })
  @IsOptional()
  postalCode?: string;

  @IsBoolean({ message: 'isDefault phải là kiểu boolean' })
  @IsOptional()
  isDefault: boolean;
}
