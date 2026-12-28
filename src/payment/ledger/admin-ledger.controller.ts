import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Actor } from '../../users/identity/actor';
import { CurrentActor } from '../../users/identity/current-actor.decorator';
import {
  AcceptOverpaymentDto,
  AllocateReceiptDto,
  CorrectLiabilityDto,
  CorrectReceiptDto,
  DuplicateSettlementDto,
  OpenRefundDto,
  PaymentIssuesQueryDto,
  ReasonDto,
  ReceiptsQueryDto,
  RecordReceiptDto,
  ReturnRefundDto,
  SucceedRefundDto,
  TransferLiabilityDto,
  VoidReceiptDto,
} from './ledger.dto';
import { LedgerQueryService } from './ledger-query.service';
import { PaymentLedgerService } from './payment-ledger.service';
import { RefundService } from './refund.service';

@ApiTags('Admin - Sổ tiền')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminLedgerController {
  constructor(
    private readonly ledger: PaymentLedgerService,
    private readonly refunds: RefundService,
    private readonly queries: LedgerQueryService,
  ) {}

  @Get('payment-issues')
  @ApiOperation({ summary: 'Các đơn và giao dịch cần xử lý, theo nhóm' })
  paymentIssues(@Query() query: PaymentIssuesQueryDto) {
    return this.queries.paymentIssues(query);
  }

  @Get('receipts')
  @ApiOperation({ summary: 'Danh sách giao dịch vào tài khoản sàn' })
  receipts(@Query() query: ReceiptsQueryDto) {
    return this.queries.receipts(query);
  }

  @Get('orders/:id/money')
  @ApiOperation({ summary: 'Toàn bộ tiền của một đơn, kể cả dòng đã gỡ, hủy' })
  orderMoney(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queries.orderMoney(id);
  }

  @Post('receipts')
  @ApiOperation({ summary: 'Ghi một dòng sao kê, có thể phân bổ ngay' })
  recordReceipt(@CurrentActor() actor: Actor, @Body() dto: RecordReceiptDto) {
    return this.ledger.recordReceipt(actor.id, dto);
  }

  @Post('receipts/:id/allocations')
  @ApiOperation({ summary: 'Phân bổ thêm tiền của giao dịch cho đơn' })
  allocate(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AllocateReceiptDto,
  ) {
    return this.ledger.allocateReceipt(actor.id, id, dto);
  }

  @Post('receipts/:id/void')
  @ApiOperation({ summary: 'Hủy một giao dịch ghi sai' })
  voidReceipt(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: VoidReceiptDto,
  ) {
    return this.ledger.voidReceipt(actor.id, id, dto);
  }

  @Post('receipts/:id/correct')
  @ApiOperation({ summary: 'Sửa giao dịch: hủy dòng cũ, ghi dòng thay thế' })
  correctReceipt(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CorrectReceiptDto,
  ) {
    return this.ledger.correctReceipt(actor.id, id, dto);
  }

  @Post('allocations/:id/release')
  @ApiOperation({ summary: 'Gỡ một phân bổ ghi sai; nợ khách giữ nguyên' })
  release(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.ledger.releaseAllocation(actor.id, id, dto);
  }

  @Post('allocations/:id/reverse-transfer')
  @ApiOperation({ summary: 'Đảo một lần chuyển nợ sang đơn khác' })
  reverseTransfer(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.ledger.reverseTransfer(actor.id, id, dto);
  }

  @Post('refund-liabilities/:id/transfer')
  @ApiOperation({ summary: 'Dùng khoản nợ khách để trả đơn khác của khách' })
  transfer(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: TransferLiabilityDto,
  ) {
    return this.ledger.transferLiability(actor.id, id, dto);
  }

  @Post('refund-liabilities/:id/correct-error')
  @ApiOperation({ summary: 'Giảm khoản nợ ghi sai, có lý do và chứng cứ' })
  correctLiability(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CorrectLiabilityDto,
  ) {
    return this.ledger.correctLiability(actor.id, id, dto);
  }

  @Post('orders/:id/overpayment-acceptance')
  @ApiOperation({ summary: 'Chấp nhận tiền thừa; phần thừa thành nợ khách' })
  acceptOverpayment(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AcceptOverpaymentDto,
  ) {
    return this.ledger.acceptOverpayment(actor.id, id, dto);
  }

  @Post('orders/:id/duplicate-settlement')
  @ApiOperation({
    summary: 'Xác nhận khách COD trả cả tiền mặt lẫn chuyển khoản',
  })
  duplicateSettlement(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DuplicateSettlementDto,
  ) {
    return this.ledger.confirmDuplicateSettlement(actor.id, id, dto);
  }

  @Post('orders/:id/close-legacy')
  @ApiOperation({ summary: 'Đóng đơn cũ đã hủy mà khách chưa từng trả tiền' })
  closeLegacy(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.ledger.closeLegacyOrder(actor.id, id, dto);
  }

  @Post('refunds')
  @ApiOperation({ summary: 'Mở một lần hoàn, trước khi chuyển tiền' })
  openRefund(@CurrentActor() actor: Actor, @Body() dto: OpenRefundDto) {
    return this.refunds.open(actor.id, dto);
  }

  @Post('refunds/:id/succeed')
  @ApiOperation({ summary: 'Ghi nhận ngân hàng đã chuyển tiền hoàn' })
  succeedRefund(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SucceedRefundDto,
  ) {
    return this.refunds.succeed(actor.id, id, dto);
  }

  @Post('refunds/:id/fail')
  @ApiOperation({ summary: 'Ghi nhận tiền hoàn chưa rời tài khoản sàn' })
  failRefund(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.refunds.fail(actor.id, id, dto);
  }

  @Post('refunds/:id/return')
  @ApiOperation({ summary: 'Ghi nhận ngân hàng trả lại tiền đã hoàn' })
  returnRefund(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReturnRefundDto,
  ) {
    return this.refunds.markReturned(actor.id, id, dto);
  }
}
