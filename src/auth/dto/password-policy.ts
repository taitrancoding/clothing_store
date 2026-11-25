import { applyDecorators } from '@nestjs/common';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72;
export const PASSWORD_COMPLEXITY_PATTERN =
  /^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/;
export const PASSWORD_COMPLEXITY_MESSAGE =
  'password must contain at least one uppercase letter, one number, and one special character';

const MIN_LENGTH_MESSAGE = `password must be at least ${PASSWORD_MIN_LENGTH} characters long`;
const MAX_LENGTH_MESSAGE = `password must be at most ${PASSWORD_MAX_LENGTH} characters long`;

/** Dùng cho mật khẩu được ĐẶT (register, reset-password). */
export function NewPassword(): PropertyDecorator {
  return applyDecorators(
    IsString(),
    MinLength(PASSWORD_MIN_LENGTH, { message: MIN_LENGTH_MESSAGE }),
    MaxLength(PASSWORD_MAX_LENGTH, { message: MAX_LENGTH_MESSAGE }),
    Matches(PASSWORD_COMPLEXITY_PATTERN, {
      message: PASSWORD_COMPLEXITY_MESSAGE,
    }),
  );
}

/** Dùng cho mật khẩu được NHẬP để đăng nhập. */
export function LoginPassword(): PropertyDecorator {
  return applyDecorators(
    IsString(),
    IsNotEmpty({ message: 'password is required' }),
    MaxLength(PASSWORD_MAX_LENGTH, { message: MAX_LENGTH_MESSAGE }),
  );
}
