import { Module } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { InventoryController } from './inventory.controller';
import { StockGateService } from './stock-gate.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [InventoryController],
  providers: [InventoryService, StockGateService],
  // OrderModule dùng cả hai: StockGateService để giữ hàng tạm trên Redis,
  // InventoryService để trừ kho thật trong transaction đặt hàng.
  exports: [InventoryService, StockGateService],
})
export class InventoryModule {}
