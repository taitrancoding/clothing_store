import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { UpsertBankAccountDto } from './dto/upsert-bank-account.dto';
import { PaymentService } from './payment.service';
import { CreatePayoutDto } from './dto/create-payout.dto';
import { CompletePayoutDto } from './dto/complete-payout.dto';
@ApiTags('Payments')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('payments')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  @Get('platform/bank-account')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Admin xem tài khoản ngân hàng & QR của sàn' })
  getPlatformBankAccount() {
    return this.paymentService.getPlatformBankAccount();
  }

  @Put('platform/bank-account')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Admin cấu hình tài khoản ngân hàng & QR của sàn' })
  upsertPlatformBankAccount(@Body() dto: UpsertBankAccountDto) {
    return this.paymentService.upsertPlatformBankAccount(dto);
  }

  @Get('shop/bank-account')
  @UseGuards(RolesGuard)
  @Roles(Role.SELLER)
  @ApiOperation({
    summary: 'Seller xem tài khoản ngân hàng & QR nhận đối soát',
  })
  getShopBankAccount(@CurrentActor() actor: Actor) {
    return this.paymentService.getShopBankAccount(actor.id);
  }

  @Put('shop/bank-account')
  @UseGuards(RolesGuard)
  @Roles(Role.SELLER)
  @ApiOperation({
    summary: 'Seller cấu hình tài khoản ngân hàng & QR nhận đối soát',
  })
  upsertShopBankAccount(
    @CurrentActor() actor: Actor,
    @Body() dto: UpsertBankAccountDto,
  ) {
    return this.paymentService.upsertShopBankAccount(actor.id, dto);
  }

  @Post('qr')
  @ApiOperation({
    summary: 'Khởi tạo thanh toán chuyển khoản và lấy link mã QR VietQR',
  })
  createPaymentQr(@CurrentActor() actor: Actor, @Body() dto: CreatePaymentDto) {
    return this.paymentService.createPayment(actor.id, dto.orderId, dto.method);
  }

  @Patch('confirm/:orderId')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Admin giả lập webhook / xác nhận đã nhận tiền chuyển khoản',
  })
  @ApiConflictResponse({
    description:
      'Payment không còn PENDING (đã SUCCESS, FAILED, REFUNDED) hoặc đã nằm trong đợt chi trả; không dữ liệu nào bị đổi',
  })
  confirmPayment(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ConfirmPaymentDto,
  ) {
    return this.paymentService.confirmPayment(orderId, dto.transactionNo);
  }

  @Get('shop/settlement-summary')
  @UseGuards(RolesGuard)
  @Roles(Role.SELLER)
  @ApiOperation({
    summary: 'Seller xem tổng hợp doanh thu đơn đã giao chờ chi trả',
  })
  getShopSettlementSummary(@CurrentActor() actor: Actor) {
    return this.paymentService.getShopSettlementSummary(actor.id);
  }

  @Get('shop/payouts')
  @UseGuards(RolesGuard)
  @Roles(Role.SELLER)
  @ApiOperation({ summary: 'Seller xem lịch sử các đợt chi trả lợi nhuận' })
  listShopPayouts(@CurrentActor() actor: Actor) {
    return this.paymentService.listShopPayouts(actor.id);
  }

  @Get('admin/shops/:shopId/settlement-summary')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Admin xem tổng hợp doanh thu chờ đối soát của 1 shop',
  })
  getAdminShopSettlementSummary(
    @Param('shopId', new ParseUUIDPipe()) shopId: string,
  ) {
    return this.paymentService.getAdminShopSettlementSummary(shopId);
  }

  @Get('admin/payouts')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Admin xem danh sách các đợt chi trả cho shop' })
  listAdminPayouts(@Query('shopId') shopId?: string) {
    return this.paymentService.listAdminPayouts(shopId);
  }

  @Post('admin/shops/:shopId/payouts')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Admin tạo đợt chi trả lợi nhuận cho shop và lấy mã VietQR chuyển tiền',
  })
  createShopPayout(
    @Param('shopId', new ParseUUIDPipe()) shopId: string,
    @Body() dto: CreatePayoutDto,
  ) {
    return this.paymentService.createShopPayout(shopId, dto);
  }

  @Patch('admin/payouts/:payoutId/complete')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Admin xác nhận đã chuyển khoản lợi nhuận cho shop',
  })
  completeShopPayout(
    @Param('payoutId', new ParseUUIDPipe()) payoutId: string,
    @Body() dto: CompletePayoutDto,
  ) {
    return this.paymentService.completeShopPayout(payoutId, dto);
  }
}
