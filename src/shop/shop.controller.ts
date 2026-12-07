import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  UseGuards,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ShopService } from './shop.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import { UpdateShopStatusDto } from './dto/update-shop-status.dto';
import { QueryAdminShopsDto } from './dto/query-admin-shops.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';

@Controller('shops')
@ApiTags('Shops')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
export class ShopController {
  constructor(private readonly shopService: ShopService) {}

  @Post()
  @ApiOperation({ summary: 'Đăng ký mở cửa hàng' })
  create(@CurrentActor() actor: Actor, @Body() dto: CreateShopDto) {
    return this.shopService.createShop(actor.id, dto);
  }

  @Get('me')
  @ApiOperation({ summary: 'Xem thông tin shop của chính mình' })
  getMyShop(@CurrentActor() actor: Actor) {
    return this.shopService.findByUserId(actor.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Cập nhật thông tin shop của mình' })
  updateShop(@CurrentActor() actor: Actor, @Body() dto: UpdateShopDto) {
    return this.shopService.updateShop(actor.id, dto);
  }

  @Get('admin')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Admin xem danh sách cửa hàng (lọc trạng thái, tìm theo tên)',
  })
  adminListShops(@Query() query: QueryAdminShopsDto) {
    return this.shopService.adminListShops(query);
  }

  // JwtAuthGuard đã chạy ở cấp class; RolesGuard chạy sau nên đã có request.actor.
  @Patch('admin/:id/status')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Admin khóa hoặc kích hoạt trạng thái cửa hàng' })
  adminUpdateStatus(
    @Param('id', ParseUUIDPipe) shopId: string,
    @Body() dto: UpdateShopStatusDto,
  ) {
    return this.shopService.adminUpdateShopStatus(shopId, dto.status);
  }
}
