import { Controller, Post, Get, Patch, Body, UseGuards } from '@nestjs/common';
import { ShopService } from './shop.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { ApiTags } from '@nestjs/swagger';

@Controller('shops')
@ApiTags('Shops')
@UseGuards(JwtAuthGuard)
export class ShopController {
  constructor(private readonly shopService: ShopService) {}

  // 1. Đăng ký mở shop mới
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateShopDto) {
    // Lấy userId từ token sau khi đã qua JwtAuthGuard (ví dụ: req.user.id)
    return this.shopService.createShop(actor.id, dto);
  }

  // 2. Xem thông tin shop của chính mình
  @Get('me')
  getMyShop(@CurrentActor() actor: Actor) {
    return this.shopService.findByUserId(actor.id);
  }

  // 3. Cập nhật thông tin shop của mình
  @Patch('me')
  updateShop(@CurrentActor() actor: Actor, @Body() dto: UpdateShopDto) {
    return this.shopService.updateShop(actor.id, dto);
  }
}
