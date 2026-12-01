import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { OrderStatus } from '../../../generated/prisma';

export class UpdateOrderDto {
  @IsEnum(OrderStatus, { message: 'Trạng thái đơn hàng không hợp lệ' })
  @IsNotEmpty({ message: 'Vui lòng chọn trạng thái mới' })
  status: OrderStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
