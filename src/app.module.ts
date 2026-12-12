import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { CacheModule } from '@nestjs/cache-manager';
import { ProductModule } from './products/product.module';
import { CategoryModule } from './category/category.module';
import { BrandModule } from './brand/brand.module';
import { CartModule } from './cart/cart.module';
import { OrderModule } from './order/order.module';
import { AddressModule } from './address/address.module';
import { ShopModule } from './shop/shop.module';
import { PaymentModule } from './payment/payment.module';
import { InventoryModule } from './inventory/inventory.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { ReviewModule } from './review/review.module';
import { UploadModule } from './upload/upload.module';
import { StatsModule } from './stats/stats.module';
@Module({
  imports: [
    // Cache in-memory toàn cục (JwtAuthGuard dùng). Cấu hình cũ
    // `store: redisStore(...)` không có tác dụng vì @nestjs/cache-manager 12
    // chỉ đọc `stores`: cache vốn đã chạy in-memory, còn client Redis kia kết
    // nối mà không được dùng và làm tiến trình thoát khi Redis mất (Q2).
    CacheModule.register({ isGlobal: true }),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 100,
      },
    ]),
    UsersModule,
    AuthModule,
    ProductModule,
    CategoryModule,
    BrandModule,
    CartModule,
    OrderModule,
    AddressModule,
    ShopModule,
    PaymentModule,
    InventoryModule,
    ReviewModule,
    UploadModule,
    StatsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
