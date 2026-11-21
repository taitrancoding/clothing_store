import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder } from '@nestjs/swagger/dist/document-builder';
import { SwaggerModule } from '@nestjs/swagger';
import { join } from 'path';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as cookieParser from 'cookie-parser';
import 'dotenv/config';
import { loadAuthConfig } from './auth/auth.config';

async function bootstrap() {
  const authConfig = loadAuthConfig();

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  console.log('kết nối thành công');

  // Đọc header Cookie thành request.cookies (refresh token sẽ nằm trong cookie).
  app.use(cookieParser());

  app.enableCors({
    origin: [...authConfig.allowedOrigins],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Shoppi-Client'],
  });

  app.useStaticAssets(join(__dirname, '..', 'uploads'), {
    prefix: '/uploads/',
  });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );

  // setup swagger
  const config = new DocumentBuilder()
    .setTitle('Clothing Store API')
    .setDescription('API documentation for the Clothing Store application')
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'JWT',
        description:
          'Nhập cái accesstoken của bạn vào dây ( không cần thêm cái bearer ở đầu) ',
        in: 'header',
      },
      'access-token',
    )
    .build();

  // setup swagger module
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);
  await app.listen(process.env.PORT ?? 3000);

  console.log(
    `Application is running on: http://localhost:${process.env.PORT}/`,
  );
  console.log(
    `Swagger API docs available at: http://localhost:${process.env.PORT}/docs`,
  );
}
bootstrap();
