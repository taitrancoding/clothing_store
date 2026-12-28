import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BankAccountOwnerType,
  Prisma,
  RefundStatus,
} from '../../../generated/prisma';
import { PrismaService } from '../../../prisma/prisma.service';
import { generatePaymentCode } from '../payment-code';
import type {
  OpenRefundDto,
  ReasonDto,
  ReturnRefundDto,
  SaveRefundRecipientDto,
  SucceedRefundDto,
} from './ledger.dto';
import {
  MoneyContext,
  Tx,
  lockOrders,
  readOrderMoney,
  recalculateOrder,
  runMoneyTransaction,
  toMoneyJson,
} from './money-ledger';
import { normalizeReference, pastMoment } from './payment-ledger.service';

const REFUND_CODE_PREFIX = 'RF';

const REFUND_INCLUDE = {
  liability: {
    include: { allocation: { select: { orderId: true, customerId: true } } },
  },
  recipient: true,
} satisfies Prisma.RefundInclude;

type RefundRow = Prisma.RefundGetPayload<{ include: typeof REFUND_INCLUDE }>;

@Injectable()
export class RefundService {
  constructor(private readonly prisma: PrismaService) {}

  /** Khách nhập tài khoản nhận hoàn, chỉ khi sàn đang nợ tiền của đơn. */
  async saveRecipient(
    userId: string,
    orderId: string,
    dto: SaveRefundRecipientDto,
  ) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, userId },
        select: { id: true },
      });
      // Đơn của người khác nhận cùng 404 với đơn không tồn tại, và không bị khóa.
      if (!order) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }
      await lockOrders(tx, [orderId]);
      const money = await readOrderMoney(tx, orderId);
      const waiting = await tx.payment.count({
        where: { orderId, status: 'REFUND_PENDING' },
      });
      if (money.owed <= money.refunded && waiting === 0) {
        throw new ConflictException('Đơn này không có khoản tiền cần hoàn');
      }
      await tx.refundRecipient.updateMany({
        where: { orderId, supersededAt: null },
        data: { supersededAt: new Date() },
      });
      const recipient = await tx.refundRecipient.create({
        data: {
          id: randomUUID(),
          orderId,
          customerId: userId,
          bankCode: dto.bankCode.trim().toUpperCase(),
          accountNumber: dto.accountNumber.replace(/[\s.-]/g, ''),
          accountHolder: dto.accountHolder.trim(),
          submittedById: userId,
        },
        select: {
          id: true,
          orderId: true,
          bankCode: true,
          accountNumber: true,
          accountHolder: true,
          submittedAt: true,
        },
      });
      return {
        message: 'Đã lưu tài khoản nhận tiền hoàn',
        data: recipient,
      };
    });
  }

  /** Giữ chỗ một lần hoàn. ADMIN chuyển tiền trong ứng dụng ngân hàng sau bước này. */
  async open(actorId: string, dto: OpenRefundDto) {
    const amount = BigInt(dto.amount);
    return runMoneyTransaction(this.prisma, async (tx) => {
      const orderId = await this.orderOfLiability(tx, dto.liabilityId);
      await lockOrders(tx, [orderId]);
      const existing = await tx.refund.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
        include: REFUND_INCLUDE,
      });
      if (existing) {
        if (
          existing.liabilityId !== dto.liabilityId ||
          existing.amount !== amount
        ) {
          throw new ConflictException(
            'idempotencyKey này đã được dùng cho một lần hoàn khác',
          );
        }
        return this.result(existing, 'Lần hoàn đã được mở trước đó');
      }

      await tx.$queryRaw`SELECT id FROM refund_liabilities WHERE id = ${dto.liabilityId} FOR UPDATE`;
      const liability = await tx.refundLiability.findUniqueOrThrow({
        where: { id: dto.liabilityId },
        include: { adjustments: true, refunds: true },
      });
      const open =
        liability.amount -
        liability.adjustments.reduce((t, a) => t + a.amount, 0n) -
        liability.refunds
          .filter(
            (r) =>
              r.status === RefundStatus.INITIATED ||
              r.status === RefundStatus.SUCCEEDED,
          )
          .reduce((t, r) => t + r.amount, 0n);
      if (amount > open) {
        throw new ConflictException(`Khoản nợ này chỉ còn ${open}đ cần hoàn`);
      }
      const recipient = await tx.refundRecipient.findFirst({
        where: { orderId, supersededAt: null },
        select: { id: true },
      });
      if (!recipient) {
        throw new ConflictException('Khách chưa nhập tài khoản nhận tiền hoàn');
      }
      const source = await tx.bankAccount.findFirst({
        where: {
          ownerType: BankAccountOwnerType.PLATFORM,
          ...(dto.sourceBankAccountId
            ? { id: dto.sourceBankAccountId }
            : { isActive: true }),
        },
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });
      if (!source) {
        throw new BadRequestException(
          'Không tìm thấy tài khoản của sàn để hoàn',
        );
      }
      const refund = await tx.refund.create({
        data: {
          id: randomUUID(),
          liabilityId: dto.liabilityId,
          recipientId: recipient.id,
          sourceBankAccountId: source.id,
          amount,
          idempotencyKey: dto.idempotencyKey,
          refundCode: REFUND_CODE_PREFIX + generatePaymentCode().slice(2),
          initiatedById: actorId,
        },
        include: REFUND_INCLUDE,
      });
      return this.result(
        refund,
        'Đã mở lần hoàn. Hãy chuyển khoản với đúng mã hoàn trong nội dung',
      );
    });
  }

  async succeed(actorId: string, refundId: string, dto: SucceedRefundDto) {
    const bankReference = normalizeReference(dto.bankReference);
    return this.settle(refundId, async (tx, refund, orderId) => {
      if (refund.status === RefundStatus.SUCCEEDED) {
        if (refund.bankReference !== bankReference) {
          throw new ConflictException(
            'Lần hoàn này đã được ghi với mã giao dịch khác',
          );
        }
        return this.result(refund, 'Kết quả đã được ghi trước đó');
      }
      this.assertStatus(refund, RefundStatus.INITIATED);
      const repeated = await tx.refund.count({
        where: {
          sourceBankAccountId: refund.sourceBankAccountId,
          bankReference,
        },
      });
      if (repeated > 0) {
        throw new ConflictException(
          'Mã giao dịch này đã được ghi cho một lần hoàn khác',
        );
      }
      const updated = await tx.refund.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.SUCCEEDED,
          bankReference,
          transferredAt: pastMoment(dto.transferredAt),
          proofKey: dto.proofKey,
          settledById: actorId,
          settledAt: new Date(),
        },
        include: REFUND_INCLUDE,
      });
      await this.recalculate(
        tx,
        orderId,
        actorId,
        'REFUND_SUCCEEDED',
        refundId,
      );
      return this.result(updated, 'Đã ghi nhận hoàn tiền');
    });
  }

  /** Tiền chưa rời tài khoản sàn: khoản nợ mở lại đủ số. */
  async fail(actorId: string, refundId: string, dto: ReasonDto) {
    return this.settle(refundId, async (tx, refund) => {
      if (refund.status === RefundStatus.FAILED) {
        return this.result(refund, 'Kết quả đã được ghi trước đó');
      }
      this.assertStatus(refund, RefundStatus.INITIATED);
      const updated = await tx.refund.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.FAILED,
          failureReason: dto.reason.trim(),
          settledById: actorId,
          settledAt: new Date(),
        },
        include: REFUND_INCLUDE,
      });
      return this.result(updated, 'Đã ghi nhận lần hoàn không thành công');
    });
  }

  /** Ngân hàng trả lại tiền đã hoàn: khoản nợ hiện lại. */
  async markReturned(actorId: string, refundId: string, dto: ReturnRefundDto) {
    const returnedReference = normalizeReference(dto.returnedReference);
    return this.settle(refundId, async (tx, refund, orderId) => {
      if (refund.status === RefundStatus.RETURNED) {
        if (refund.returnedReference !== returnedReference) {
          throw new ConflictException(
            'Lần hoàn này đã được ghi trả lại với mã giao dịch khác',
          );
        }
        return this.result(refund, 'Kết quả đã được ghi trước đó');
      }
      this.assertStatus(refund, RefundStatus.SUCCEEDED);
      const repeated = await tx.refund.count({
        where: {
          sourceBankAccountId: refund.sourceBankAccountId,
          returnedReference,
        },
      });
      if (repeated > 0) {
        throw new ConflictException(
          'Mã giao dịch này đã được ghi cho một lần trả lại khác',
        );
      }
      const updated = await tx.refund.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.RETURNED,
          returnedReference,
          returnedAt: pastMoment(dto.returnedAt),
          returnedRecordedById: actorId,
        },
        include: REFUND_INCLUDE,
      });
      await this.recalculate(tx, orderId, actorId, 'REFUND_RETURNED', refundId);
      return this.result(updated, 'Đã ghi nhận tiền hoàn bị trả lại');
    });
  }

  private async settle<T>(
    refundId: string,
    work: (tx: Tx, refund: RefundRow, orderId: string) => Promise<T>,
  ): Promise<T> {
    return runMoneyTransaction(this.prisma, async (tx) => {
      const target = await tx.refund.findUnique({
        where: { id: refundId },
        include: REFUND_INCLUDE,
      });
      if (!target) {
        throw new NotFoundException('Không tìm thấy lần hoàn tiền');
      }
      const { orderId } = target.liability.allocation;
      await lockOrders(tx, [orderId]);
      const refund = await tx.refund.findUniqueOrThrow({
        where: { id: refundId },
        include: REFUND_INCLUDE,
      });
      return work(tx, refund, orderId);
    });
  }

  private assertStatus(refund: RefundRow, expected: RefundStatus): void {
    if (refund.status !== expected) {
      throw new ConflictException(
        `Lần hoàn đang ở trạng thái ${refund.status}, không thể thực hiện thao tác này`,
      );
    }
  }

  private async orderOfLiability(tx: Tx, liabilityId: string): Promise<string> {
    const liability = await tx.refundLiability.findUnique({
      where: { id: liabilityId },
      select: { allocation: { select: { orderId: true } } },
    });
    if (!liability) {
      throw new NotFoundException('Không tìm thấy khoản nợ khách');
    }
    return liability.allocation.orderId;
  }

  private async recalculate(
    tx: Tx,
    orderId: string,
    actorId: string,
    cause: MoneyContext['cause'],
    refundId: string,
  ): Promise<void> {
    await recalculateOrder(tx, orderId, { actorId, cause, refundId });
  }

  private result(refund: RefundRow, message: string) {
    const { liability, recipient, ...fields } = refund;
    return {
      message,
      data: toMoneyJson({
        ...fields,
        orderId: liability.allocation.orderId,
        recipient: {
          bankCode: recipient.bankCode,
          accountNumber: recipient.accountNumber,
          accountHolder: recipient.accountHolder,
        },
      }),
    };
  }
}
