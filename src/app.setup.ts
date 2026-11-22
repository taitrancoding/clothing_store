import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as cookieParser from 'cookie-parser';
import type { AuthConfig } from './auth/auth.config';

export function configureApp(
  app: NestExpressApplication,
  authConfig: AuthConfig,
): void {
  // Đọc header Cookie thành request.cookies (refresh token nằm trong cookie).
  app.use(cookieParser());

  app.enableCors({
    origin: [...authConfig.allowedOrigins],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Shoppi-Client'],
    exposedHeaders: ['Retry-After'],
  });

  // Tiền tố /api: cookie refresh dùng Path=/api/auth (AUTH_COOKIE_PATH).
  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
}
