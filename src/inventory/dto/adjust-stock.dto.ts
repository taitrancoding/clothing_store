import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min, NotEquals } from 'class-validator';
import { MAX_STOCK_ADJUSTMENT } from '../inventory.constants';

export class AdjustStockDto {
  /**
   * Số lượng cộng thêm (dương) hoặc trừ bớt (âm), KHÔNG phải tồn kho mới.
   * Gửi "cộng 5" thay vì "đặt thành 15" để không ghi đè lên các đơn hàng vừa
   * trừ kho trong lúc người bán đang nhập liệu (lost update).
   */
  @ApiProperty({
    example: 50,
    description:
      'Số lượng cộng thêm (dương) hoặc trừ bớt (âm). Không phải tồn kho mới.',
  })
  @IsInt({ message: 'Số lượng điều chỉnh phải là một số nguyên' })
  @NotEquals(0, { message: 'Số lượng điều chỉnh phải khác 0' })
  @Min(-MAX_STOCK_ADJUSTMENT, {
    message: `Mỗi lần chỉ được giảm tối đa ${MAX_STOCK_ADJUSTMENT} đơn vị`,
  })
  @Max(MAX_STOCK_ADJUSTMENT, {
    message: `Mỗi lần chỉ được thêm tối đa ${MAX_STOCK_ADJUSTMENT} đơn vị`,
  })
  delta: number;
}
