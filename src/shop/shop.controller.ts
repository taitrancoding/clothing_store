import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  UseGuards,
  Param,
} from '@nestjs/common';
import { ShopService } from './shop.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { ShopStatus } from '../../generated/prisma';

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

  @Patch('admin/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Admin khóa hoặc kích hoạt trạng thái cửa hàng' })
  adminUpdateStatus(
    @Param('id') shopId: string,
    @Body('status') status: ShopStatus,
  ) {
    return this.shopService.adminUpdateShopStatus(shopId, status);
  }
}
