import { PaymentService } from './payment.service';
import {
  Controller,
  Post,
  Body,
  Param,
  UseGuards,
  Patch,
} from '@nestjs/common';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('Payments')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('payments')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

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
    summary: 'Admin giả lập webhook/ xác nhận đã nhận tiền chuyển khoản',
  })
  confirmPayment(
    @Param('orderId') orderId: string,
    @Body('transactionNo') transactionNo: string,
  ) {
    return this.paymentService.confirmPayment(orderId, transactionNo);
  }
}
