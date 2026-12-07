import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { ShopStatus } from '../../../generated/prisma';

export class UpdateShopStatusDto {
  @ApiProperty({ enum: ShopStatus, example: ShopStatus.ACTIVE })
  @IsEnum(ShopStatus, {
    message: `status chỉ nhận: ${Object.values(ShopStatus).join(', ')}`,
  })
  status: ShopStatus;
}
