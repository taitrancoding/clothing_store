import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewCancellationDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  refundWindowText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminNote?: string;
}
