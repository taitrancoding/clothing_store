import { IsEnum, IsNotEmpty } from 'class-validator';
import { OrderStatus } from '../../../generated/prisma';

export class UpdateOrderDto {
  @IsEnum(OrderStatus, { message: 'Trạng thái đơn hàng không hợp lệ' })
  @IsNotEmpty({ message: 'Vui lòng chọn trạng thái mới' })
  status: OrderStatus;
}
