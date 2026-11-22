import { Transform } from 'class-transformer';
import { IsEmail, MaxLength } from 'class-validator';
import { LoginPassword } from './password-policy';

export class LoginDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'invalid email format' })
  @MaxLength(255)
  email: string;

  @LoginPassword()
  password: string;
}
