import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpsertBankAccountDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  bankCode: string; // VD: MB, VCB, TCB, ACB

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  bankName: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  accountNumber: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  accountName: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  qrImageUrl?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
