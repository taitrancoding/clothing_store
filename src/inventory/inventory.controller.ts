import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InventoryService } from './inventory.service';
import { AdjustStockDto } from './dto/adjust-stock.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';

// Quyền truy cập được kiểm tra trong service bằng QUYỀN SỞ HỮU shop
// (người gọi phải là chủ của shop chứa biến thể), không chỉ bằng role.
@ApiTags('Inventory')
@ApiBearerAuth('access-token')
// T3.1.1: Seller API → cần role SELLER (RolesGuard sau JwtAuthGuard), như các route
// shop/... của Order và Payment. Ownership + shop ACTIVE vẫn kiểm tra ở InventoryService.
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SELLER)
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get('shop')
  @ApiOperation({ summary: 'Xem tồn kho các biến thể thuộc cửa hàng của tôi' })
  getShopInventory(
    @CurrentActor() actor: Actor,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.inventoryService.getShopInventory(actor.id, { page, limit });
  }

  @Patch('variants/:variantId/stock')
  @ApiOperation({
    summary: 'Nhập thêm hoặc giảm tồn kho của một biến thể thuộc cửa hàng',
  })
  adjustStock(
    @CurrentActor() actor: Actor,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() dto: AdjustStockDto,
  ) {
    return this.inventoryService.adjustStock(actor.id, variantId, dto);
  }
}
