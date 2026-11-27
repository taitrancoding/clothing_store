import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { UpsertBankAccountDto } from './dto/upsert-bank-account.dto';
import { PaymentService } from './payment.service';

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
  createPaymentQr(@Body() dto: CreatePaymentDto) {
    return this.paymentService.createPayment(dto.orderId, dto.method);
  }

  @Patch('confirm/:orderId')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Admin giả lập webhook / xác nhận đã nhận tiền chuyển khoản',
  })
  confirmPayment(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body('transactionNo') transactionNo: string,
  ) {
    return this.paymentService.confirmPayment(orderId, transactionNo);
  }
}
