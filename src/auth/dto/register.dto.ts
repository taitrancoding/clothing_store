import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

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

  @IsString()
  @MinLength(8, { message: 'password must be at least 8 characters long' })
  @MaxLength(72, { message: 'password must be at most 72 characters long' })
  @Matches(
    /^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/,
    {
      message:
        'password must contain at least one uppercase letter, one number, and one special character',
    },
  )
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
