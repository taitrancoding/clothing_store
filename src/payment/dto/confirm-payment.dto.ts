import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ConfirmPaymentDto {
  @IsOptional()
  @IsString({ message: 'Mã giao dịch ngân hàng phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Mã giao dịch ngân hàng tối đa 120 ký tự' })
  transactionNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  proofImageUrl?: string;
}
