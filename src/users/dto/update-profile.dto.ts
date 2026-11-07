import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  fullName?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9+()\-\s]{8,20}$/, {
    message: 'phone must be 8-20 characters using digits and +()- only',
  })
  phone?: string;

  @IsString()
  @IsOptional()
  @IsUrl({}, { message: 'Avatar phải là một đường dẫn URL hợp lệ' })
  avatar?: string;
}
