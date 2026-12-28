import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BankAccountOwnerType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SettlementChannel,
} from '../../../generated/prisma';
import { PrismaService } from '../../../prisma/prisma.service';
import type { ConfirmPaymentDto } from '../dto/confirm-payment.dto';
import type {
  AcceptOverpaymentDto,
  AllocateReceiptDto,
  AllocationItemDto,
  CorrectLiabilityDto,
  CorrectReceiptDto,
  DuplicateSettlementDto,
  ReasonDto,
  RecordReceiptDto,
  TransferLiabilityDto,
  VoidReceiptDto,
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

/** Đồng hồ của ngân hàng và của server có thể lệch nhau một chút. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const PAYMENT_CODE_IN_TEXT = /SP[0-9A-HJKMNP-TV-Z]{12}/g;

export function normalizeReference(value: string): string {
  return value.replace(/\s/g, '').toUpperCase();
}

/** Thời điểm client gửi lên; không nhận thời điểm ở tương lai. */
export function pastMoment(value: string): Date {
  const moment = new Date(value);
  if (moment.getTime() > Date.now() + CLOCK_SKEW_MS) {
    throw new BadRequestException('Thời điểm giao dịch không được ở tương lai');
  }
  return moment;
}

function replayedDifferently(): ConflictException {
  return new ConflictException(
    'requestId này đã được dùng cho một yêu cầu có nội dung khác',
  );
}

const RECEIPT_INCLUDE = {
  allocations: { include: { liabilities: { include: { adjustments: true } } } },
} satisfies Prisma.PaymentReceiptInclude;

type ReceiptRow = Prisma.PaymentReceiptGetPayload<object>;

type ReceiptFields = Omit<
  RecordReceiptDto,
  'allocations' | 'customerEvidence'
> & { replacesReceiptId?: string };

@Injectable()
export class PaymentLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Giao dịch và phân bổ ----

  async recordReceipt(actorId: string, dto: RecordReceiptDto) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(
        tx,
        dto.allocations.map((a) => a.orderId),
      );
      const existing = await tx.paymentReceipt.findUnique({
        where: { requestId: dto.requestId },
        include: { allocations: { where: { requestId: dto.requestId } } },
      });
      if (existing) {
        const sameReceipt =
          existing.kind === dto.kind &&
          existing.bankReference === normalizeReference(dto.bankReference) &&
          existing.amount === BigInt(dto.amount) &&
          existing.receivedAt.getTime() ===
            new Date(dto.receivedAt).getTime() &&
          (dto.receivingBankAccountId === undefined ||
            existing.receivingBankAccountId === dto.receivingBankAccountId);
        if (
          !sameReceipt ||
          !sameAllocations(existing.allocations, dto.allocations)
        ) {
          throw replayedDifferently();
        }
        return this.receiptResult(tx, existing.id, 'Giao dịch đã được ghi');
      }

      const receipt = await this.createReceipt(tx, actorId, dto);
      await this.allocateRows(tx, actorId, receipt.id, dto);
      await this.recalculate(tx, dto.allocations, {
        actorId,
        cause: 'RECEIPT_ALLOCATED',
        receiptId: receipt.id,
      });
      return this.receiptResult(tx, receipt.id, 'Ghi giao dịch thành công');
    });
  }

  async allocateReceipt(
    actorId: string,
    receiptId: string,
    dto: AllocateReceiptDto,
  ) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(
        tx,
        dto.allocations.map((a) => a.orderId),
      );
      await this.lockReceipt(tx, receiptId);
      const replayed = await tx.paymentReceiptAllocation.findMany({
        where: { requestId: dto.requestId },
      });
      if (replayed.length > 0) {
        if (
          replayed.some((a) => a.receiptId !== receiptId) ||
          !sameAllocations(replayed, dto.allocations)
        ) {
          throw replayedDifferently();
        }
        return this.receiptResult(tx, receiptId, 'Phân bổ đã được ghi');
      }

      await this.allocateRows(tx, actorId, receiptId, dto);
      await this.recalculate(tx, dto.allocations, {
        actorId,
        cause: 'RECEIPT_ALLOCATED',
        receiptId,
      });
      return this.receiptResult(tx, receiptId, 'Phân bổ thành công');
    });
  }

  /** Gỡ một phân bổ ghi sai. Nghĩa vụ hoàn đã ghi trên phân bổ không đổi. */
  async releaseAllocation(
    actorId: string,
    allocationId: string,
    dto: ReasonDto,
  ) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      const target = await this.findAllocation(tx, allocationId);
      await lockOrders(tx, [target.orderId]);
      await this.lockReceipt(tx, target.receiptId);
      const allocation = await this.findAllocation(tx, allocationId);
      if (allocation.releasedAt) {
        return this.receiptResult(
          tx,
          target.receiptId,
          'Phân bổ đã được gỡ trước đó',
        );
      }
      const money = await readOrderMoney(tx, target.orderId);
      const inUse =
        money.allocations.find((a) => a.id === allocationId)?.inUse ?? 0n;
      if (allocation.sourceAdjustment && inUse > 0n) {
        throw new ConflictException(
          'Tiền này được chuyển từ khoản nợ của đơn khác; hãy đảo lần chuyển trước khi gỡ',
        );
      }
      await tx.paymentReceiptAllocation.update({
        where: { id: allocationId },
        data: {
          releasedAt: new Date(),
          releasedById: actorId,
          releaseReason: dto.reason.trim(),
        },
      });
      await recalculateOrder(tx, target.orderId, {
        actorId,
        cause: 'RECEIPT_RELEASED',
        receiptId: target.receiptId,
      });
      return this.receiptResult(tx, target.receiptId, 'Gỡ phân bổ thành công');
    });
  }

  async voidReceipt(actorId: string, receiptId: string, dto: VoidReceiptDto) {
    return this.withReceiptOrders(receiptId, [], async (tx, receipt) => {
      if (receipt.voidedAt) {
        return this.receiptResult(tx, receiptId, 'Giao dịch đã được hủy');
      }
      const orderIds = await this.retireReceipt(tx, actorId, receiptId, dto);
      await this.recalculate(
        tx,
        orderIds.map((orderId) => ({ orderId })),
        { actorId, cause: 'RECEIPT_VOIDED', receiptId },
      );
      return this.receiptResult(tx, receiptId, 'Hủy giao dịch thành công');
    });
  }

  /** Sửa một dòng sao kê ghi sai: hủy dòng cũ và ghi dòng thay thế trong cùng transaction. */
  async correctReceipt(
    actorId: string,
    receiptId: string,
    dto: CorrectReceiptDto,
  ) {
    const newOrderIds = dto.allocations.map((a) => a.orderId);
    return this.withReceiptOrders(
      receiptId,
      newOrderIds,
      async (tx, receipt) => {
        if (receipt.voidedAt) {
          const replacement = await tx.paymentReceipt.findUnique({
            where: { requestId: dto.requestId },
          });
          if (replacement?.replacesReceiptId === receiptId) {
            return this.receiptResult(
              tx,
              replacement.id,
              'Giao dịch đã được sửa',
            );
          }
          throw new ConflictException('Giao dịch này đã bị hủy trước đó');
        }
        const oldOrderIds = await this.retireReceipt(
          tx,
          actorId,
          receiptId,
          dto,
        );
        const replacement = await this.createReceipt(tx, actorId, {
          ...dto,
          receivingBankAccountId:
            dto.receivingBankAccountId ?? receipt.receivingBankAccountId,
          replacesReceiptId: receiptId,
        });
        await this.allocateRows(tx, actorId, replacement.id, dto);
        await this.recalculate(
          tx,
          [...oldOrderIds, ...newOrderIds].map((orderId) => ({ orderId })),
          { actorId, cause: 'RECEIPT_CORRECTED', receiptId: replacement.id },
        );
        return this.receiptResult(
          tx,
          replacement.id,
          'Sửa giao dịch thành công',
        );
      },
    );
  }

  // ---- Nghĩa vụ hoàn ----

  /** Khách đồng ý dùng khoản sàn đang nợ để trả một đơn khác của chính mình. */
  async transferLiability(
    actorId: string,
    liabilityId: string,
    dto: TransferLiabilityDto,
  ) {
    const amount = BigInt(dto.amount);
    return runMoneyTransaction(this.prisma, async (tx) => {
      const source = (await this.findLiability(tx, liabilityId)).allocation;
      if (source.orderId === dto.toOrderId) {
        throw new BadRequestException('Đơn nhận tiền phải khác đơn đang nợ');
      }
      await lockOrders(tx, [source.orderId, dto.toOrderId]);
      await this.lockReceipt(tx, source.receiptId);

      const replayed = await this.findAdjustment(
        tx,
        liabilityId,
        dto.requestId,
      );
      if (replayed) {
        if (
          replayed.amount !== amount ||
          replayed.toAllocation?.orderId !== dto.toOrderId
        ) {
          throw replayedDifferently();
        }
        return this.orderMoneyResult(tx, dto.toOrderId, 'Đã chuyển trước đó');
      }

      await this.assertLiabilityOpen(tx, liabilityId, amount);
      const target = await tx.order.findUniqueOrThrow({
        where: { id: dto.toOrderId },
        include: { payment: true },
      });
      if (target.userId !== source.customerId) {
        throw new ConflictException(
          'Chỉ chuyển được tiền sang đơn của cùng khách',
        );
      }
      if (target.status === OrderStatus.CANCELLED) {
        throw new ConflictException('Đơn nhận tiền đã bị hủy');
      }
      const missing =
        BigInt(target.payment?.amount ?? target.totalPrice) -
        (await readOrderMoney(tx, target.id)).inUse;
      if (
        amount > missing ||
        target.payment?.status === PaymentStatus.SUCCESS
      ) {
        throw new ConflictException(
          `Đơn nhận tiền chỉ còn thiếu ${missing > 0n ? missing : 0n}đ`,
        );
      }
      await this.assertNotAllocated(tx, source.receiptId, target.id);

      const allocationId = randomUUID();
      await tx.refundLiabilityAdjustment.create({
        data: {
          id: randomUUID(),
          liabilityId,
          kind: 'TRANSFERRED_TO_ORDER',
          amount,
          toAllocationId: allocationId,
          reason: dto.reason.trim(),
          evidence: dto.evidence.trim(),
          requestId: dto.requestId,
          createdById: actorId,
        },
      });
      await tx.paymentReceiptAllocation.create({
        data: {
          id: allocationId,
          receiptId: source.receiptId,
          orderId: target.id,
          customerId: target.userId,
          amount,
          reason: dto.reason.trim(),
          requestId: dto.requestId,
          allocatedById: actorId,
        },
      });
      await this.recalculate(
        tx,
        [{ orderId: source.orderId }, { orderId: target.id }],
        { actorId, cause: 'LIABILITY_ADJUSTED' },
      );
      return this.orderMoneyResult(tx, target.id, 'Chuyển tiền thành công');
    });
  }

  /** Nghĩa vụ ghi sai, ví dụ giao dịch không có thật. Không có tiền nào được chuyển. */
  async correctLiability(
    actorId: string,
    liabilityId: string,
    dto: CorrectLiabilityDto,
  ) {
    const amount = BigInt(dto.amount);
    return runMoneyTransaction(this.prisma, async (tx) => {
      const { orderId } = (await this.findLiability(tx, liabilityId))
        .allocation;
      await lockOrders(tx, [orderId]);
      const replayed = await this.findAdjustment(
        tx,
        liabilityId,
        dto.requestId,
      );
      if (replayed) {
        if (
          replayed.amount !== amount ||
          replayed.kind !== 'RECORDED_IN_ERROR'
        ) {
          throw replayedDifferently();
        }
        return this.orderMoneyResult(tx, orderId, 'Đã điều chỉnh trước đó');
      }
      const { allocation } = await this.assertLiabilityOpen(
        tx,
        liabilityId,
        amount,
      );
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { status: true },
      });
      if (order.status === OrderStatus.CANCELLED && !allocation.releasedAt) {
        throw new ConflictException(
          'Đơn đã hủy: hãy gỡ phân bổ ghi sai trước khi điều chỉnh khoản nợ',
        );
      }
      await tx.refundLiabilityAdjustment.create({
        data: {
          id: randomUUID(),
          liabilityId,
          kind: 'RECORDED_IN_ERROR',
          amount,
          reason: dto.reason.trim(),
          evidence: dto.evidence.trim(),
          requestId: dto.requestId,
          createdById: actorId,
        },
      });
      await recalculateOrder(tx, orderId, {
        actorId,
        cause: 'LIABILITY_ADJUSTED',
      });
      return this.orderMoneyResult(tx, orderId, 'Điều chỉnh thành công');
    });
  }

  /** Đảo một lần chuyển nợ: phần tiền đang trả đơn nhận lại thành nợ khách. */
  async reverseTransfer(actorId: string, allocationId: string, dto: ReasonDto) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      const { orderId } = await this.findAllocation(tx, allocationId);
      await lockOrders(tx, [orderId]);
      const allocation = await this.findAllocation(tx, allocationId);
      if (!allocation.sourceAdjustment) {
        throw new ConflictException('Phân bổ này không đến từ một khoản nợ');
      }
      const money = await readOrderMoney(tx, orderId);
      const inUse =
        money.allocations.find((a) => a.id === allocationId)?.inUse ?? 0n;
      if (inUse === 0n) {
        return this.orderMoneyResult(tx, orderId, 'Lần chuyển đã được đảo');
      }
      await tx.refundLiability.create({
        data: {
          id: randomUUID(),
          allocationId,
          cause: 'TRANSFER_REVERSED',
          amount: inUse,
          note: dto.reason.trim(),
          createdById: actorId,
        },
      });
      await recalculateOrder(tx, orderId, {
        actorId,
        cause: 'LIABILITY_ADJUSTED',
      });
      return this.orderMoneyResult(tx, orderId, 'Đảo lần chuyển thành công');
    });
  }

  async acceptOverpayment(
    actorId: string,
    orderId: string,
    dto: AcceptOverpaymentDto,
  ) {
    const expected = BigInt(dto.expectedTotal);
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(tx, [orderId]);
      const replayed = await tx.paymentOverpaymentAcceptance.findUnique({
        where: { requestId: dto.requestId },
      });
      if (replayed) {
        if (
          replayed.orderId !== orderId ||
          replayed.acceptedTotal !== expected
        ) {
          throw replayedDifferently();
        }
        return this.orderMoneyResult(tx, orderId, 'Đã chấp nhận trước đó');
      }

      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { payment: { select: { amount: true } } },
      });
      if (order.status === OrderStatus.CANCELLED) {
        throw new ConflictException('Đơn đã hủy: toàn bộ tiền đã là nợ khách');
      }
      const money = await readOrderMoney(tx, orderId);
      const due = BigInt(order.payment?.amount ?? order.totalPrice);
      if (money.inUse !== expected) {
        throw new ConflictException(
          `Đơn hiện đã nhận ${money.inUse}đ, khác số bạn đang thấy; vui lòng tải lại`,
        );
      }
      if (money.inUse <= due) {
        throw new ConflictException('Đơn không có tiền thừa');
      }

      const acceptance = await tx.paymentOverpaymentAcceptance.create({
        data: {
          id: randomUUID(),
          orderId,
          dueAmount: due,
          acceptedTotal: money.inUse,
          reason: dto.reason.trim(),
          requestId: dto.requestId,
          acceptedById: actorId,
        },
      });
      // Tiền đến sau cùng được xem là phần thừa trước.
      let excess = money.inUse - due;
      for (const allocation of [...money.allocations].reverse()) {
        const amount = allocation.inUse < excess ? allocation.inUse : excess;
        if (amount > 0n) {
          await tx.refundLiability.create({
            data: {
              id: randomUUID(),
              allocationId: allocation.id,
              cause: 'OVERPAYMENT',
              acceptanceId: acceptance.id,
              amount,
              createdById: actorId,
            },
          });
          excess -= amount;
        }
      }
      await recalculateOrder(tx, orderId, {
        actorId,
        cause: 'OVERPAYMENT_ACCEPTED',
      });
      return this.orderMoneyResult(tx, orderId, 'Đã chấp nhận tiền thừa');
    });
  }

  /**
   * Khách COD trả cả tiền mặt lẫn chuyển khoản. Đơn được tính bằng tiền thu hộ; toàn bộ tiền chuyển
   * khoản thành nợ khách.
   */
  async confirmDuplicateSettlement(
    actorId: string,
    orderId: string,
    dto: DuplicateSettlementDto,
  ) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(tx, [orderId]);
      const receipt = await this.lockReceipt(tx, dto.receiptId);
      const replayed = await tx.paymentReceiptAllocation.findFirst({
        where: { requestId: dto.requestId },
      });
      if (replayed) {
        if (
          replayed.orderId !== orderId ||
          replayed.receiptId !== dto.receiptId
        ) {
          throw replayedDifferently();
        }
        return this.orderMoneyResult(tx, orderId, 'Đã xác nhận trước đó');
      }

      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { payment: true },
      });
      if (
        order.payment?.method !== PaymentMethod.COD ||
        order.status !== OrderStatus.DELIVERED
      ) {
        throw new ConflictException('Chỉ áp dụng cho đơn COD đã giao');
      }
      const due = BigInt(order.payment.amount);
      const money = await readOrderMoney(tx, orderId);
      const free = await this.freeAmount(tx, receipt);
      const note = `${dto.reason.trim()} | Chứng cứ: ${dto.evidence.trim()}`;
      const isRemittance = receipt.kind === SettlementChannel.COD_REMITTANCE;

      if (isRemittance && money.inUse === money.codInUse) {
        throw new ConflictException('Đơn chưa có tiền chuyển khoản');
      }
      if (!isRemittance && money.codInUse < due) {
        throw new ConflictException('Đơn chưa được trả đủ bằng tiền thu hộ');
      }
      if (isRemittance && free < due) {
        throw new ConflictException(
          'Đợt nộp không còn đủ tiền cho đơn này, chưa thể xác nhận trả hai lần',
        );
      }
      if (!isRemittance && free === 0n) {
        throw new ConflictException('Giao dịch không còn tiền để phân bổ');
      }

      if (isRemittance) {
        await tx.refundLiability.createMany({
          data: money.allocations
            .filter((a) => a.inUse > 0n)
            .map((a) => ({
              id: randomUUID(),
              allocationId: a.id,
              cause: 'DUPLICATE_SETTLEMENT',
              amount: a.inUse,
              note,
              createdById: actorId,
            })),
        });
      } else {
        await this.identifyCustomer(
          tx,
          actorId,
          receipt,
          order.userId,
          [orderId],
          dto.evidence,
        );
      }
      const allocationId = randomUUID();
      const amount = isRemittance ? due : free;
      await tx.paymentReceiptAllocation.create({
        data: {
          id: allocationId,
          receiptId: receipt.id,
          orderId,
          customerId: order.userId,
          amount,
          reason: note.slice(0, 1100),
          requestId: dto.requestId,
          allocatedById: actorId,
        },
      });
      if (!isRemittance) {
        await tx.refundLiability.create({
          data: {
            id: randomUUID(),
            allocationId,
            cause: 'DUPLICATE_SETTLEMENT',
            amount,
            note,
            createdById: actorId,
          },
        });
      }
      await recalculateOrder(tx, orderId, {
        actorId,
        cause: 'RECEIPT_ALLOCATED',
        receiptId: receipt.id,
      });
      return this.orderMoneyResult(tx, orderId, 'Đã xác nhận trả hai lần');
    });
  }

  /** Đơn hủy, được đánh dấu đã trả từ trước khi có sổ, mà sao kê cho thấy khách chưa từng trả. */
  async closeLegacyOrder(actorId: string, orderId: string, dto: ReasonDto) {
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(tx, [orderId]);
      const payment = await tx.payment.findUnique({
        where: { orderId },
        include: { cutoverState: true, order: { select: { status: true } } },
      });
      if (
        payment?.status === PaymentStatus.CLOSED &&
        payment.cutoverState?.paymentStatus === PaymentStatus.SUCCESS
      ) {
        return this.orderMoneyResult(tx, orderId, 'Đơn đã được đóng trước đó');
      }
      const money = await readOrderMoney(tx, orderId);
      if (
        payment?.order.status !== OrderStatus.CANCELLED ||
        payment.cutoverState?.paymentStatus !== PaymentStatus.SUCCESS ||
        payment.method === PaymentMethod.COD ||
        money.proven > 0n
      ) {
        throw new ConflictException(
          'Chỉ đóng được đơn chuyển khoản cũ đã hủy và chưa ghi nhận đồng nào',
        );
      }
      await recalculateOrder(tx, orderId, {
        actorId,
        cause: 'LEGACY_CLOSED',
        note: dto.reason.trim(),
      });
      return this.orderMoneyResult(tx, orderId, 'Đóng đơn cũ thành công');
    });
  }

  /**
   * Xác nhận một bước cho ADMIN: ghi một giao dịch đúng bằng số tiền còn thiếu của đơn rồi phân bổ
   * hết cho đơn đó. Không đổi trạng thái đơn hàng. Khách trả gộp, thiếu hay thừa thì dùng recordReceipt.
   */
  async confirmPayment(
    actorId: string,
    orderId: string,
    dto: ConfirmPaymentDto,
  ) {
    const bankReference = normalizeReference(dto.transactionNo ?? '');
    if (!bankReference) {
      throw new BadRequestException(
        'Vui lòng nhập mã giao dịch ngân hàng để xác nhận thanh toán',
      );
    }
    return runMoneyTransaction(this.prisma, async (tx) => {
      await lockOrders(tx, [orderId]);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { payment: true },
      });
      if (order.status === OrderStatus.CANCELLED) {
        throw new BadRequestException(
          'Đơn hàng đã bị hủy, không thể xác nhận thanh toán',
        );
      }
      const { payment } = order;
      if (payment?.status === PaymentStatus.SUCCESS) {
        throw new ConflictException(
          'Thanh toán của đơn hàng này đã được xác nhận trước đó',
        );
      }
      if (payment && payment.status !== PaymentStatus.PENDING) {
        throw new ConflictException(
          `Thanh toán của đơn hàng đang ở trạng thái ${payment.status}, không thể xác nhận`,
        );
      }
      if (payment?.payoutId) {
        throw new ConflictException(
          'Khoản thanh toán của đơn này đã nằm trong đợt chi trả cho shop',
        );
      }
      const missing =
        BigInt(payment?.amount ?? order.totalPrice) -
        (await readOrderMoney(tx, orderId)).inUse;
      if (missing <= 0n) {
        throw new ConflictException(
          'Đơn đã nhận thừa tiền và đang chờ chấp nhận tiền thừa',
        );
      }

      const kind =
        dto.channel ??
        (payment?.method === PaymentMethod.COD
          ? SettlementChannel.COD_REMITTANCE
          : SettlementChannel.CUSTOMER_TRANSFER);
      const requestId = randomUUID();
      const amount = missing.toString();
      const receipt = await this.createReceipt(tx, actorId, {
        requestId,
        kind,
        bankReference,
        amount,
        receivedAt: dto.receivedAt ?? new Date().toISOString(),
        receivingBankAccountId: payment?.receivingBankAccountId ?? undefined,
      });
      const allocations = [
        { orderId, amount, reason: 'ADMIN xác nhận đã nhận tiền của đơn' },
      ];
      await this.allocateRows(tx, actorId, receipt.id, {
        requestId,
        allocations,
        customerEvidence: `ADMIN xác nhận trực tiếp cho đơn ${orderId}`,
      });
      await this.recalculate(tx, allocations, {
        actorId,
        cause: 'RECEIPT_ALLOCATED',
        receiptId: receipt.id,
      });
      return {
        message: 'Xác nhận thanh toán thành công',
        data: await tx.payment.findUniqueOrThrow({
          where: { orderId },
          select: {
            id: true,
            orderId: true,
            amount: true,
            method: true,
            status: true,
            settledVia: true,
            paidAt: true,
          },
        }),
      };
    });
  }

  // ---- Bước dùng chung, luôn chạy khi đang giữ khóa đơn ----

  private async createReceipt(tx: Tx, actorId: string, dto: ReceiptFields) {
    const receivedAt = pastMoment(dto.receivedAt);
    const bankReference = normalizeReference(dto.bankReference);
    const amount = BigInt(dto.amount);
    const account = await tx.bankAccount.findFirst({
      where: {
        ownerType: BankAccountOwnerType.PLATFORM,
        ...(dto.receivingBankAccountId
          ? { id: dto.receivingBankAccountId }
          : { isActive: true }),
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    if (!account) {
      throw new BadRequestException(
        'Không tìm thấy tài khoản nhận tiền của sàn',
      );
    }

    const sameReference = await tx.paymentReceipt.findMany({
      where: {
        receivingBankAccountId: account.id,
        bankReference,
        voidedAt: null,
      },
      orderBy: { referenceOccurrence: 'desc' },
    });
    const claimsDistinct =
      dto.distinctFromReceiptId !== undefined &&
      dto.distinctEvidence !== undefined;
    if (sameReference.length > 0 && !claimsDistinct) {
      const [found] = sameReference;
      throw new ConflictException({
        statusCode: 409,
        code: 'RECEIPT_ALREADY_RECORDED',
        message: 'Mã giao dịch này đã được ghi trước đó',
        receipt: toMoneyJson({
          id: found.id,
          amount: found.amount,
          receivedAt: found.receivedAt,
          recordedById: found.recordedById,
        }),
      });
    }
    if (
      sameReference.length > 0 &&
      !sameReference.some((r) => r.id === dto.distinctFromReceiptId)
    ) {
      throw new BadRequestException(
        'Giao dịch được chỉ ra không cùng tài khoản và cùng mã',
      );
    }
    if (
      sameReference.some(
        (r) =>
          r.amount === amount &&
          r.receivedAt.getTime() === receivedAt.getTime(),
      )
    ) {
      throw new ConflictException(
        'Trùng cả mã, số tiền và thời điểm: đây là cùng một dòng sao kê',
      );
    }

    const isRepeat = sameReference.length > 0;
    return tx.paymentReceipt.create({
      data: {
        id: randomUUID(),
        kind: dto.kind,
        receivingBankAccountId: account.id,
        bankReference,
        referenceOccurrence: isRepeat
          ? sameReference[0].referenceOccurrence + 1
          : 1,
        distinctFromReceiptId: isRepeat ? dto.distinctFromReceiptId : null,
        distinctEvidence: isRepeat ? dto.distinctEvidence?.trim() : null,
        amount,
        receivedAt,
        recordedById: actorId,
        requestId: dto.requestId,
        note: dto.note?.trim() || null,
        transferContent: dto.transferContent?.trim() || null,
        replacesReceiptId: dto.replacesReceiptId ?? null,
      },
    });
  }

  private async allocateRows(
    tx: Tx,
    actorId: string,
    receiptId: string,
    dto: {
      requestId: string;
      allocations: AllocationItemDto[];
      customerEvidence?: string;
    },
  ): Promise<void> {
    if (dto.allocations.length === 0) {
      return;
    }
    const receipt = await this.lockReceipt(tx, receiptId);
    if (receipt.voidedAt) {
      throw new ConflictException('Giao dịch này đã bị hủy');
    }
    const wanted = dto.allocations.reduce(
      (total, a) => total + BigInt(a.amount),
      0n,
    );
    const free = await this.freeAmount(tx, receipt);
    if (wanted > free) {
      throw new ConflictException(
        `Giao dịch chỉ còn ${free}đ chưa phân bổ, không đủ ${wanted}đ`,
      );
    }

    const orderIds = dto.allocations.map((a) => a.orderId);
    const orders = await tx.order.findMany({
      where: { id: { in: orderIds } },
      include: { payment: true },
    });
    if (receipt.kind === SettlementChannel.CUSTOMER_TRANSFER) {
      const owners = new Set(orders.map((order) => order.userId));
      if (owners.size > 1) {
        throw new ConflictException(
          'Một giao dịch chuyển khoản chỉ phân bổ được cho các đơn của cùng khách',
        );
      }
      await this.identifyCustomer(
        tx,
        actorId,
        receipt,
        orders[0].userId,
        orderIds,
        dto.customerEvidence,
      );
    }

    for (const item of dto.allocations) {
      const order = orders.find((o) => o.id === item.orderId);
      if (!order) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }
      await this.assertNotAllocated(tx, receiptId, order.id);
      await this.assertChannelAvailable(tx, receipt.kind, order, item.amount);
      await tx.paymentReceiptAllocation.create({
        data: {
          id: randomUUID(),
          receiptId,
          orderId: order.id,
          customerId: order.userId,
          amount: BigInt(item.amount),
          reason: item.reason.trim(),
          requestId: dto.requestId,
          allocatedById: actorId,
        },
      });
    }
  }

  /** Một đơn COD chỉ được tính bằng một kênh tiền. */
  private async assertChannelAvailable(
    tx: Tx,
    kind: string,
    order: {
      id: string;
      status: OrderStatus;
      totalPrice: number;
      payment: { method: PaymentMethod; amount: number } | null;
    },
    amount: string,
  ): Promise<void> {
    if (order.status === OrderStatus.CANCELLED) {
      if (kind === SettlementChannel.COD_REMITTANCE) {
        throw new ConflictException(
          'Đơn đã hủy không nhận tiền thu hộ; hãy để tiền ở mục chưa phân bổ',
        );
      }
      return;
    }
    const money = await readOrderMoney(tx, order.id);
    const isRemittance = kind === SettlementChannel.COD_REMITTANCE;
    if (isRemittance) {
      if (
        order.payment?.method !== PaymentMethod.COD ||
        order.status !== OrderStatus.DELIVERED
      ) {
        throw new ConflictException(
          'Tiền thu hộ chỉ ghi được cho đơn COD đã giao',
        );
      }
      if (
        money.inUse === money.codInUse &&
        money.codInUse + BigInt(amount) > BigInt(order.payment.amount)
      ) {
        throw new ConflictException(
          'Tiền thu hộ vượt số còn phải thu của đơn; phần dư để ở mục chưa phân bổ',
        );
      }
    }
    const otherChannel = isRemittance
      ? money.inUse - money.codInUse
      : money.codInUse;
    if (otherChannel > 0n) {
      throw new ConflictException({
        statusCode: 409,
        code: 'ALREADY_SETTLED',
        message: isRemittance
          ? 'Đơn đã nhận tiền chuyển khoản. Bỏ đơn khỏi đợt nộp, hoặc xác nhận khách trả hai lần'
          : 'Đơn đã nhận tiền thu hộ. Gỡ tiền thu hộ ghi sai, hoặc xác nhận khách trả hai lần',
        orderId: order.id,
      });
    }
  }

  /** Gán khách cho giao dịch một lần, theo mã trong nội dung chuyển khoản hoặc chứng cứ của ADMIN. */
  private async identifyCustomer(
    tx: Tx,
    actorId: string,
    receipt: ReceiptRow,
    customerId: string,
    orderIds: string[],
    evidence: string | undefined,
  ): Promise<void> {
    if (receipt.customerId) {
      if (receipt.customerId !== customerId) {
        throw new ConflictException('Giao dịch này thuộc về khách khác');
      }
      return;
    }
    const content = normalizeReference(receipt.transferContent ?? '');
    const codes = content.match(PAYMENT_CODE_IN_TEXT) ?? [];
    const matched = await tx.payment.findMany({
      where: {
        OR: [
          { paymentCode: { in: codes } },
          { orderId: { in: orderIds }, paymentCode: { not: null } },
        ],
      },
      select: { paymentCode: true, order: { select: { userId: true } } },
    });
    const owners = new Set(
      matched
        .filter(
          (p) =>
            p.paymentCode &&
            content.includes(normalizeReference(p.paymentCode)),
        )
        .map((p) => p.order.userId),
    );
    if ([...owners].some((owner) => owner !== customerId)) {
      throw new ConflictException(
        'Nội dung chuyển khoản chứa mã thanh toán của khách khác',
      );
    }
    const byCode = owners.has(customerId);
    if (!byCode && !evidence?.trim()) {
      throw new BadRequestException(
        'Nội dung chuyển khoản không có mã thanh toán của khách; vui lòng nhập chứng cứ xác định khách',
      );
    }
    await tx.paymentReceipt.update({
      where: { id: receipt.id },
      data: {
        customerId,
        customerBasis: byCode ? 'PAYMENT_CODE' : 'MANUAL',
        customerEvidence: evidence?.trim() || null,
        customerIdentifiedById: actorId,
        customerIdentifiedAt: new Date(),
      },
    });
  }

  /**
   * Gỡ mọi phân bổ, xóa nợ ghi sai bằng điều chỉnh, rồi hủy giao dịch. Trả về các đơn cần tính lại.
   * Giao dịch đã có tiền hoàn thì không hủy được: mã giao dịch là dấu vết của tiền đã trả.
   */
  private async retireReceipt(
    tx: Tx,
    actorId: string,
    receiptId: string,
    dto: {
      requestId: string;
      reason: string;
      evidence: string;
      expectedLiabilityTotal: string;
    },
  ): Promise<string[]> {
    const reason = dto.reason.trim();
    const allocations = await tx.paymentReceiptAllocation.findMany({
      where: { receiptId },
      include: { sourceAdjustment: true },
    });
    const refunds = await tx.refund.count({
      where: {
        liability: { allocation: { receiptId } },
        status: { in: ['INITIATED', 'SUCCEEDED'] },
      },
    });
    if (refunds > 0) {
      throw new ConflictException(
        'Giao dịch đã có tiền hoàn cho khách nên không hủy hay sửa được',
      );
    }
    const openTotal = (await this.openLiabilities(tx, receiptId)).reduce(
      (total, liability) => total + liability.open,
      0n,
    );
    if (openTotal !== BigInt(dto.expectedLiabilityTotal)) {
      throw new ConflictException(
        `Giao dịch đang có ${openTotal}đ nợ khách, khác số bạn đang thấy; vui lòng tải lại`,
      );
    }

    for (const allocation of allocations.filter((a) => !a.releasedAt)) {
      const money = await readOrderMoney(tx, allocation.orderId);
      const inUse =
        money.allocations.find((a) => a.id === allocation.id)?.inUse ?? 0n;
      if (allocation.sourceAdjustment && inUse > 0n) {
        await tx.refundLiability.create({
          data: {
            id: randomUUID(),
            allocationId: allocation.id,
            cause: 'TRANSFER_REVERSED',
            amount: inUse,
            note: reason,
            createdById: actorId,
          },
        });
      }
      await tx.paymentReceiptAllocation.update({
        where: { id: allocation.id },
        data: {
          releasedAt: new Date(),
          releasedById: actorId,
          releaseReason: reason,
        },
      });
    }
    for (const { id, open } of await this.openLiabilities(tx, receiptId)) {
      await tx.refundLiabilityAdjustment.create({
        data: {
          id: randomUUID(),
          liabilityId: id,
          kind: 'RECORDED_IN_ERROR',
          amount: open,
          reason,
          evidence: dto.evidence.trim(),
          requestId: dto.requestId,
          createdById: actorId,
        },
      });
    }
    await tx.paymentReceipt.update({
      where: { id: receiptId },
      data: { voidedAt: new Date(), voidedById: actorId, voidReason: reason },
    });
    return [...new Set(allocations.map((a) => a.orderId))];
  }

  private async openLiabilities(tx: Tx, receiptId: string) {
    const liabilities = await tx.refundLiability.findMany({
      where: { allocation: { receiptId } },
      include: { adjustments: { select: { amount: true } } },
      orderBy: { id: 'asc' },
    });
    return liabilities
      .map(({ id, amount, adjustments }) => ({
        id,
        open: adjustments.reduce((left, a) => left - a.amount, amount),
      }))
      .filter(({ open }) => open > 0n);
  }

  /**
   * Khóa mọi đơn từng nhận tiền từ giao dịch, rồi mới khóa giao dịch. Danh sách đọc trước khi khóa có
   * thể đã cũ; khi đó chạy lại từ đầu, không khóa thêm đơn sau khi đã giữ giao dịch.
   */
  private async withReceiptOrders<T>(
    receiptId: string,
    extraOrderIds: string[],
    work: (tx: Tx, receipt: ReceiptRow) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await runMoneyTransaction(this.prisma, async (tx) => {
        const before = await this.receiptOrderIds(tx, receiptId);
        await lockOrders(tx, [...before, ...extraOrderIds]);
        const receipt = await this.lockReceipt(tx, receiptId);
        const after = await this.receiptOrderIds(tx, receiptId);
        if (after.some((id) => !before.includes(id))) {
          return { stale: true as const };
        }
        return { stale: false as const, value: await work(tx, receipt) };
      });
      if (!result.stale) {
        return result.value;
      }
    }
    throw new ConflictException(
      'Giao dịch đang được người khác thay đổi, vui lòng thử lại',
    );
  }

  private async receiptOrderIds(tx: Tx, receiptId: string): Promise<string[]> {
    const rows = await tx.paymentReceiptAllocation.findMany({
      where: { receiptId },
      select: { orderId: true },
      distinct: ['orderId'],
    });
    return rows.map((row) => row.orderId);
  }

  private async lockReceipt(tx: Tx, receiptId: string): Promise<ReceiptRow> {
    await tx.$queryRaw`SELECT id FROM payment_receipts WHERE id = ${receiptId} FOR UPDATE`;
    const receipt = await tx.paymentReceipt.findUnique({
      where: { id: receiptId },
    });
    if (!receipt) {
      throw new NotFoundException('Không tìm thấy giao dịch');
    }
    return receipt;
  }

  private async freeAmount(tx: Tx, receipt: ReceiptRow): Promise<bigint> {
    const [{ used }] = await tx.$queryRaw<{ used: string }[]>(
      Prisma.sql`SELECT receipt_committed(${receipt.id})::text AS used`,
    );
    return receipt.amount - BigInt(used);
  }

  private async assertNotAllocated(
    tx: Tx,
    receiptId: string,
    orderId: string,
  ): Promise<void> {
    const live = await tx.paymentReceiptAllocation.count({
      where: { receiptId, orderId, releasedAt: null },
    });
    if (live > 0) {
      throw new ConflictException(
        'Giao dịch này đang có phân bổ cho đơn; gỡ phân bổ cũ trước khi ghi lại',
      );
    }
  }

  private async findAllocation(tx: Tx, id: string) {
    const allocation = await tx.paymentReceiptAllocation.findUnique({
      where: { id },
      include: { sourceAdjustment: true },
    });
    if (!allocation) {
      throw new NotFoundException('Không tìm thấy phân bổ');
    }
    return allocation;
  }

  private async findLiability(tx: Tx, id: string) {
    const liability = await tx.refundLiability.findUnique({
      where: { id },
      include: { allocation: true, adjustments: true, refunds: true },
    });
    if (!liability) {
      throw new NotFoundException('Không tìm thấy khoản nợ khách');
    }
    return liability;
  }

  private findAdjustment(tx: Tx, liabilityId: string, requestId: string) {
    return tx.refundLiabilityAdjustment.findFirst({
      where: { liabilityId, requestId },
      include: { toAllocation: { select: { orderId: true } } },
    });
  }

  private async assertLiabilityOpen(tx: Tx, id: string, amount: bigint) {
    const liability = await this.findLiability(tx, id);
    const adjusted = liability.adjustments.reduce((t, a) => t + a.amount, 0n);
    const refunding = liability.refunds
      .filter((r) => r.status === 'INITIATED' || r.status === 'SUCCEEDED')
      .reduce((t, r) => t + r.amount, 0n);
    const open = liability.amount - adjusted - refunding;
    if (amount > open) {
      throw new ConflictException(`Khoản nợ này chỉ còn ${open}đ`);
    }
    return liability;
  }

  private async recalculate(
    tx: Tx,
    targets: { orderId: string }[],
    context: MoneyContext,
  ): Promise<void> {
    const orderIds = [...new Set(targets.map((t) => t.orderId))].sort();
    for (const orderId of orderIds) {
      await recalculateOrder(tx, orderId, context);
    }
  }

  private async receiptResult(tx: Tx, receiptId: string, message: string) {
    const receipt = await tx.paymentReceipt.findUniqueOrThrow({
      where: { id: receiptId },
      include: RECEIPT_INCLUDE,
    });
    return {
      message,
      data: toMoneyJson({
        ...receipt,
        unallocatedAmount: receipt.voidedAt
          ? 0n
          : await this.freeAmount(tx, receipt),
      }),
    };
  }

  private async orderMoneyResult(tx: Tx, orderId: string, message: string) {
    const [money, payment] = await Promise.all([
      readOrderMoney(tx, orderId),
      tx.payment.findUnique({
        where: { orderId },
        select: { status: true, method: true, settledVia: true },
      }),
    ]);
    return {
      message,
      data: toMoneyJson({
        orderId,
        payment,
        receivedAmount: money.inUse,
        owedAmount: money.owed - money.refunded,
        refundedAmount: money.refunded,
      }),
    };
  }
}

function sameAllocations(
  stored: { orderId: string; amount: bigint }[],
  wanted: AllocationItemDto[],
): boolean {
  return (
    stored.length === wanted.length &&
    wanted.every((item) =>
      stored.some(
        (row) =>
          row.orderId === item.orderId && row.amount === BigInt(item.amount),
      ),
    )
  );
}
