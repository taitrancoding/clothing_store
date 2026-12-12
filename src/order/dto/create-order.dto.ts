import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  IsString,
  IsUUID,
  ValidateIf,
} from 'class-validator';

/** Số dòng giỏ tối đa cho một lần checkout khi client gửi cartItemIds (quyết định Q6). */
export const MAX_CHECKOUT_CART_ITEMS = 100;

export class CreateOrderDto {
  @ApiProperty({ example: 'Nguyễn Văn A' })
  @IsString({ message: 'Tên người nhận phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Tên người nhận không được để trống' })
  receiverName: string;

  @ApiProperty({ example: '0901234567' })
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Số điện thoại không được để trống' })
  phone: string;

  @ApiProperty({ example: '12 Lê Lợi, Quận 1, TP.HCM' })
  @IsString({ message: 'Địa chỉ phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Địa chỉ không được để trống' })
  shippingAddress: string;

  /**
   * Các dòng giỏ (CartItem.id) cần đặt. Mỗi dòng được đặt với toàn bộ số lượng đang có
   * trong giỏ; giá, số lượng, biến thể, sản phẩm và shop đều đọc từ database.
   *
   * - Không gửi (undefined): đặt toàn bộ giỏ như contract cũ.
   * - null, chuỗi, mảng rỗng, phần tử không phải UUID v4, phần tử trùng, quá 100 phần tử: 400.
   *
   * Dùng ValidateIf thay cho @IsOptional: @IsOptional bỏ qua cả null, khiến null bị hiểu
   * thành "đặt toàn bộ giỏ".
   */
  @ApiPropertyOptional({
    description:
      'Mã các dòng giỏ cần đặt (UUID v4, không trùng, 1–100 phần tử). Không gửi trường này thì đặt toàn bộ giỏ.',
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: MAX_CHECKOUT_CART_ITEMS,
    uniqueItems: true,
    example: ['6f1c2b9e-3c1a-4d7e-9b8a-2f4e5d6c7b8a'],
  })
  @ValidateIf((dto: CreateOrderDto) => dto.cartItemIds !== undefined)
  @IsArray({ message: 'Danh sách sản phẩm cần đặt phải là một mảng' })
  @ArrayNotEmpty({ message: 'Vui lòng chọn ít nhất một sản phẩm để đặt hàng' })
  @ArrayMaxSize(MAX_CHECKOUT_CART_ITEMS, {
    message: `Mỗi lần đặt hàng tối đa ${MAX_CHECKOUT_CART_ITEMS} sản phẩm`,
  })
  @ArrayUnique({ message: 'Danh sách sản phẩm cần đặt bị trùng' })
  @IsUUID('4', { each: true, message: 'Mã sản phẩm trong giỏ không hợp lệ' })
  cartItemIds?: string[];
}
