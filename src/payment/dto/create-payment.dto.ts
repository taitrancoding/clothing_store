import { IsEnum, IsNotEmpty, IsString } from 'class-validator';
import { PaymentMethod } from '../../../generated/prisma';

export class CreatePaymentDto {
  @IsNotEmpty({ message: 'Mã đơn hàng không được để trống' })
  @IsString()
  orderId: string;

  @IsEnum(PaymentMethod, { message: 'Phương thức thanh toán không hợp lệ' })
  method: PaymentMethod;
}
