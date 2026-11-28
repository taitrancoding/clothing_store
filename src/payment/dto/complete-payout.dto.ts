import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CompletePayoutDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  referenceCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  proofImageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
