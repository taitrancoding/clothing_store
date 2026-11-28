import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreatePayoutDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
