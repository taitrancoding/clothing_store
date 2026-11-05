import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { CartService } from './cart.service';
import { AddToCartDto } from './dto/add-to-cart.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';

@ApiTags('Cart')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Xem giỏ hàng của tôi' })
  getCart(@CurrentActor() actor: Actor) {
    return this.cartService.getCart(actor.id);
  }

  @Post('items')
  @ApiOperation({ summary: 'Thêm sản phẩm vào giỏ hàng' })
  addToCart(@CurrentActor() actor: Actor, @Body() dto: AddToCartDto) {
    return this.cartService.addToCart(actor.id, dto);
  }

  @Patch('items/:id')
  @ApiOperation({ summary: 'Cập nhập số lượng sản phẩm trong giỏ' })
  updateQuantity(
    @CurrentActor() actor: Actor,
    @Param('id') itemId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cartService.updateItemQuantity(actor.id, itemId, dto);
  }

  @Delete('items/:id')
  @ApiOperation({ summary: 'Xóa một sản phảm khỏi giỏ hàng' })
  @HttpCode(200)
  removeItem(@CurrentActor() actor: Actor, @Param('id') itemId: string) {
    return this.cartService.removeItem(actor.id, itemId);
  }
}
