import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { NewPassword } from './password-policy';

export class RegisterDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'invalid email format' })
  @Matches(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, {
    message: 'email must be a valid email address (e.g., user@example.com)',
  })
  @MaxLength(255)
  email: string;

  @NewPassword()
  password: string;

  @IsOptional()
  @IsString()
  @MaxLength(120, { message: 'full name must be at most 120 characters long' })
  fullName?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9+()\-\s]{8,20}$/, {
    message: 'phone must be 8-20 characters using digits and +()- only',
  })
  phone?: string;
}
