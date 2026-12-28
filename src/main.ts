import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder } from '@nestjs/swagger/dist/document-builder';
import { SwaggerModule } from '@nestjs/swagger';
import { NestExpressApplication } from '@nestjs/platform-express';
import 'dotenv/config';
import { configureApp } from './app.setup';
import { loadAuthConfig } from './auth/auth.config';
import { serveUploads } from './upload/upload.config';

async function bootstrap() {
  const authConfig = loadAuthConfig();

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  console.log('kết nối thành công');

  // cookie-parser, CORS (credentials), tiền tố `api`, ValidationPipe: xem app.setup.ts
  configureApp(app, authConfig);

  // Cùng thư mục Multer ghi file (UPLOAD_DIR hoặc <cwd>/uploads), không suy ra từ __dirname.
  const uploadDir = serveUploads(app);
  console.log(`Serving uploads from: ${uploadDir}`);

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
  // Ctrl+C hoặc SIGTERM: ngừng nhận request mới, chờ request đang chạy rồi mới thoát.
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);

  console.log(
    `Application is running on: http://localhost:${process.env.PORT}/`,
  );
  console.log(
    `Swagger API docs available at: http://localhost:${process.env.PORT}/docs`,
  );
}
bootstrap();
