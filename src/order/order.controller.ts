import {
  Get,
  Controller,
  Patch,
  Body,
  Post,
  Param,
  UseGuards,
  Query,
  ParseEnumPipe,
} from '@nestjs/common';
import { OrderStatus } from '../../generated/prisma';
import { OrderService } from './order.service';
import { CreateOrderDto } from '../order/dto/create-order.dto';
import { UpdateOrderDto } from '../order/dto/update-order.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CancelOrderDto } from './dto/cancel.order.dto';
@ApiTags('Orders')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrderController {
  constructor(private readonly orderService: OrderService) {}

  @Post()
  @ApiOperation({ summary: 'Tạo đơn hàng từ giỏ hàng hiện tại' })
  createOrder(@CurrentActor() actor: Actor, @Body() dto: CreateOrderDto) {
    return this.orderService.createOrder(actor.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Xem danh sách đơn hàng' })
  getOrders(@CurrentActor() actor: Actor) {
    return this.orderService.getOrders(actor.id, actor.roles);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết đơn hàng theo ID' })
  getOrderById(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.orderService.getOrderById(id, actor.id, actor.roles);
  }

  @Get('shop/orders')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SELLER)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Xem danh sách đơn hàng thuộc cửa hàng của seller' })
  getShopOrders(
    @CurrentActor() actor: Actor,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status', new ParseEnumPipe(OrderStatus, { optional: true }))
    status?: OrderStatus,
  ) {
    return this.orderService.getShopOrders(actor.id, { page, limit, status });
  }

  @Get(':id/cancel-preview')
  @ApiOperation({
    summary:
      'Lấy thông tin đơn hàng, sản phẩm, lý do và dự kiến hoàn tiền cho form hủy đơn',
  })
  getCancelPreview(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.orderService.getCancelPreview(id, actor.id);
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary:
      'Gửi yêu cầu hủy đơn hàng kèm lý do, minh chứng ảnh/video và hoàn kho',
  })
  cancelOrder(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.orderService.cancelOrder(id, actor.id, dto);
  }

  @Patch(':id/status')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Cập nhật trạng thái đơn hàng' })
  updateStatus(@Param('id') id: string, @Body() dto: UpdateOrderDto) {
    return this.orderService.updateStatus(id, dto);
  }

  @Post('checkout')
  @ApiOperation({
    summary: 'Thanh toán giỏ hàng (tự động tách đơn theo từng shop',
  })
  checkout(@CurrentActor() actor: Actor, @Body() dto: CreateOrderDto) {
    return this.orderService.createOrder(actor.id, dto);
  }
}
