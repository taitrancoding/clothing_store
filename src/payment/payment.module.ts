import { Module } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { PaymentController } from './payment.controller';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AdminLedgerController } from './ledger/admin-ledger.controller';
import { LedgerQueryService } from './ledger/ledger-query.service';
import { PaymentLedgerService } from './ledger/payment-ledger.service';
import { RefundService } from './ledger/refund.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [PaymentController, AdminLedgerController],
  providers: [
    PaymentService,
    PaymentLedgerService,
    RefundService,
    LedgerQueryService,
  ],
})
export class PaymentModule {}
