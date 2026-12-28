import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { SettlementChannel } from '../../../generated/prisma';

export class ConfirmPaymentDto {
  @IsOptional()
  @IsString({ message: 'Mã giao dịch ngân hàng phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Mã giao dịch ngân hàng tối đa 120 ký tự' })
  transactionNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  proofImageUrl?: string;

  /** Tiền vào bằng đường nào. Mặc định: COD là tiền thu hộ, còn lại là chuyển khoản. */
  @IsOptional()
  @IsEnum(SettlementChannel, { message: 'Kênh tiền không hợp lệ' })
  channel?: SettlementChannel;

  /** Thời điểm ngân hàng ghi có; bỏ trống thì lấy lúc xác nhận. */
  @IsOptional()
  @IsISO8601(
    { strict: true },
    { message: 'Thời điểm nhận tiền phải theo định dạng ISO 8601' },
  )
  receivedAt?: string;
}
