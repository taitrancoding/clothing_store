import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder } from '@nestjs/swagger/dist/document-builder';
import { SwaggerModule } from '@nestjs/swagger';
import 'dotenv/config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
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
    .build();

  // setup swagger module
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);
  await app.listen(process.env.PORT ?? 3000);

  console.log(
    `Application is running on: http://localhost:${process.env.PORT}/`,
  );
  console.log(
    `Swagger API docs available at: http://localhost:${process.env.PORT}/api`,
  );
}
bootstrap();
