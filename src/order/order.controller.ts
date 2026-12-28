import {
  Get,
  Controller,
  Patch,
  Body,
  Post,
  Param,
  UseGuards,
  Query,
  applyDecorators,
} from '@nestjs/common';
import { OrderService } from './order.service';
import { CreateOrderDto } from '../order/dto/create-order.dto';
import { UpdateOrderDto } from '../order/dto/update-order.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
} from '@nestjs/swagger';
import { CancelOrderDto } from './dto/cancel.order.dto';
import { QueryShopOrdersDto } from './dto/query-shop-orders.dto';

/** Tài liệu Swagger chung cho POST /orders và POST /orders/checkout (cùng gọi createOrder). */
function ApiCheckout(summary: string) {
  return applyDecorators(
    ApiOperation({
      summary,
      description: [
        'Đặt hàng từ giỏ của người đang đăng nhập; tự tách một đơn cho mỗi shop. Tất cả hoặc không: một dòng lỗi thì không đơn nào được tạo.',
        '',
        '- Có `cartItemIds`: chỉ đặt các dòng đó (1–100 mã UUID v4, không trùng). Mỗi dòng đặt toàn bộ số lượng đang có trong giỏ.',
        '- Không gửi `cartItemIds`: đặt toàn bộ giỏ (hành vi cũ, giữ để tương thích).',
        '',
        'Giá và số lượng lấy từ DB, không nhận từ client. Biến thể, sản phẩm và shop phải đang ACTIVE.',
        'Thành công: các dòng trong `data.checkedOutCartItemIds` đã được xóa khỏi giỏ; dòng khác giữ nguyên.',
        '',
        'Lỗi nghiệp vụ có body `{ statusCode, code, message, error, cartItemIds }`.',
      ].join('\n'),
    }),
    ApiCreatedResponse({
      description:
        '`{ message: "Đặt hàng thành công", data: { totalOrdersCreated, orders, checkedOutCartItemIds } }`',
    }),
    ApiBadRequestResponse({
      description:
        'Body không hợp lệ (thông điệp của DTO); `CART_EMPTY`: không gửi `cartItemIds` và giỏ trống; `OUT_OF_STOCK`: không đủ hàng.',
    }),
    ApiConflictResponse({
      description:
        '`CART_ITEMS_CHANGED`: có mã không thuộc giỏ của người gọi hoặc dòng vừa đổi, cần tải lại giỏ; `CART_ITEM_UNAVAILABLE`: biến thể, sản phẩm hoặc shop không còn bán; hoặc xung đột giao dịch sau 3 lần thử (không có `code`).',
    }),
  );
}

@ApiTags('Orders')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrderController {
  constructor(private readonly orderService: OrderService) {}

  @Post()
  @ApiCheckout('Tạo đơn hàng từ giỏ hàng hiện tại')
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
  @Roles(Role.SELLER)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Xem danh sách đơn hàng thuộc cửa hàng của seller' })
  getShopOrders(
    @CurrentActor() actor: Actor,
    @Query() query: QueryShopOrdersDto,
  ) {
    return this.orderService.getShopOrders(actor.id, query);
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
  @ApiOperation({
    summary: 'Cập nhật trạng thái đơn hàng; hủy đơn bắt buộc có `note`',
  })
  updateStatus(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: UpdateOrderDto,
  ) {
    return this.orderService.updateStatus(id, dto, actor);
  }

  @Post('checkout')
  @ApiCheckout('Thanh toán giỏ hàng (tự động tách đơn theo từng shop)')
  checkout(@CurrentActor() actor: Actor, @Body() dto: CreateOrderDto) {
    return this.orderService.createOrder(actor.id, dto);
  }
}
