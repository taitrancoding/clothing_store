import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ConfirmPaymentDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  proofImageUrl?: string;
}
