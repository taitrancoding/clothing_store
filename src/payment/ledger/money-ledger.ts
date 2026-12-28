import {
  ConflictException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SettlementChannel,
} from '../../../generated/prisma';
import type { PrismaService } from '../../../prisma/prisma.service';
import {
  handlePrismaError,
  isRetryablePrismaError,
} from '../../../prisma/prisma-error.util';
import { calculateSplitAmounts } from '../vietqr.util';

export type Tx = Prisma.TransactionClient;

export type StatusChangeCause =
  | 'RECEIPT_ALLOCATED'
  | 'RECEIPT_RELEASED'
  | 'RECEIPT_CORRECTED'
  | 'RECEIPT_VOIDED'
  | 'OVERPAYMENT_ACCEPTED'
  | 'ORDER_CANCELLED'
  | 'LIABILITY_ADJUSTED'
  | 'REFUND_SUCCEEDED'
  | 'REFUND_RETURNED'
  | 'LEGACY_CLOSED';

export interface MoneyContext {
  actorId: string;
  cause: StatusChangeCause;
  /** Bắt buộc với nguyên nhân RECEIPT_*. */
  receiptId?: string;
  /** Bắt buộc với nguyên nhân REFUND_*. */
  refundId?: string;
  note?: string;
}

export interface AllocationMoney {
  id: string;
  receiptId: string;
  kind: SettlementChannel;
  receivedAt: Date;
  releasedAt: Date | null;
  /** Tiền đang trả đơn. */
  inUse: bigint;
  /** Nghĩa vụ hoàn còn ghi trên phân bổ, kể cả phần đã hoàn. */
  owed: bigint;
  /** Tiền đã chuyển sang đơn khác. */
  moved: bigint;
}

export interface OrderMoney {
  allocations: AllocationMoney[];
  /** N: tổng tiền đang trả đơn. */
  inUse: bigint;
  /** Phần của N là tiền thu hộ COD. */
  codInUse: bigint;
  /** D: tổng nghĩa vụ hoàn. */
  owed: bigint;
  /** F: tiền đã hoàn thật. */
  refunded: bigint;
  /** E: tổng tiền từng được chứng minh cho đơn. */
  proven: bigint;
}

const logger = new Logger('MoneyLedger');
const MAX_ATTEMPTS = 3;
const TRANSACTION_TIMEOUT_MS = 15_000;

const sum = (values: bigint[]): bigint =>
  values.reduce((total, value) => total + value, 0n);

/** Khóa mọi đơn của một thao tác tiền trong một câu lệnh, theo cùng thứ tự id với luồng chi trả. */
export async function lockOrders(tx: Tx, orderIds: string[]): Promise<void> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) {
    return;
  }
  const locked = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(ids)}) ORDER BY id COLLATE "C" FOR UPDATE`,
  );
  if (locked.length !== ids.length) {
    throw new NotFoundException('Không tìm thấy đơn hàng');
  }
}

/** Tiền của một đơn, tính từ sổ. Để ra quyết định thì phải đọc sau khi đã khóa đơn. */
export async function readOrderMoney(
  client: Pick<Tx, '$queryRaw'>,
  orderId: string,
): Promise<OrderMoney> {
  const rows = await client.$queryRaw<
    {
      id: string;
      receiptId: string;
      kind: SettlementChannel;
      receivedAt: Date;
      releasedAt: Date | null;
      inUse: string;
      owed: string;
      moved: string;
    }[]
  >(Prisma.sql`
    SELECT a.id, a.receipt_id AS "receiptId", r.kind, r.received_at AS "receivedAt", a.released_at AS "releasedAt",
           allocation_in_use(a.id)::text AS "inUse", allocation_liability(a.id)::text AS owed,
           allocation_moved(a.id)::text AS moved
      FROM payment_receipt_allocations a JOIN payment_receipts r ON r.id = a.receipt_id
     WHERE a.order_id = ${orderId}
     ORDER BY r.received_at, a.allocated_at, a.id`);
  const allocations = rows.map((row) => ({
    ...row,
    inUse: BigInt(row.inUse),
    owed: BigInt(row.owed),
    moved: BigInt(row.moved),
  }));
  const [{ refunded }] =
    allocations.length === 0
      ? [{ refunded: '0' }]
      : await client.$queryRaw<{ refunded: string }[]>(
          Prisma.sql`SELECT order_refunded(${orderId})::text AS refunded`,
        );
  return {
    allocations,
    inUse: sum(allocations.map((a) => a.inUse)),
    codInUse: sum(
      allocations
        .filter((a) => a.kind === SettlementChannel.COD_REMITTANCE)
        .map((a) => a.inUse),
    ),
    owed: sum(allocations.map((a) => a.owed)),
    refunded: BigInt(refunded),
    proven: sum(allocations.map((a) => a.inUse + a.owed + a.moved)),
  };
}

const MONEY_ORDER_INCLUDE = {
  payment: { include: { cutoverState: true } },
  items: {
    take: 1,
    include: {
      productVariant: {
        include: {
          product: { select: { shop: { select: { commissionRate: true } } } },
        },
      },
    },
  },
} satisfies Prisma.OrderInclude;

type MoneyOrder = Prisma.OrderGetPayload<{
  include: typeof MONEY_ORDER_INCLUDE;
}>;
type MoneyPayment = NonNullable<MoneyOrder['payment']>;

/**
 * Đưa Payment về đúng trạng thái theo sổ tiền, sau mỗi thao tác đổi tiền hoặc hủy đơn. Bên gọi đang
 * giữ khóa đơn. Không bao giờ đổi trạng thái đơn hàng.
 */
export async function recalculateOrder(
  tx: Tx,
  orderId: string,
  context: MoneyContext,
): Promise<OrderMoney> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: MONEY_ORDER_INCLUDE,
  });
  let money = await readOrderMoney(tx, orderId);

  if (order.status === OrderStatus.CANCELLED) {
    if (money.inUse > 0n) {
      await oweMoneyInUse(tx, money, context);
      money = await readOrderMoney(tx, orderId);
    }
    // Đơn hủy khi chưa có Payment: nghĩa vụ đã đủ, không tạo Payment.
    if (order.payment) {
      const next = await cancelledStatus(tx, order.payment, money, context);
      await changeStatus(tx, order, order.payment, next, null, money, context);
    }
    return money;
  }

  await settleActiveOrder(tx, order, money, context);
  return money;
}

/** Mọi tiền khách đã trả cho đơn bị hủy trở thành nghĩa vụ hoàn. */
async function oweMoneyInUse(
  tx: Tx,
  money: OrderMoney,
  context: MoneyContext,
): Promise<void> {
  await tx.refundLiability.createMany({
    data: money.allocations
      .filter((a) => a.inUse > 0n)
      .map((a) => ({
        id: randomUUID(),
        allocationId: a.id,
        cause:
          context.cause === 'ORDER_CANCELLED'
            ? 'ORDER_CANCELLED'
            : 'PAID_AFTER_CANCEL',
        amount: a.inUse,
        createdById: context.actorId,
      })),
  });
}

async function cancelledStatus(
  tx: Tx,
  payment: MoneyPayment,
  money: OrderMoney,
  context: MoneyContext,
): Promise<PaymentStatus> {
  if (money.owed > money.refunded) {
    return PaymentStatus.REFUND_PENDING;
  }
  const paidBeforeLedger =
    payment.cutoverState?.paymentStatus === PaymentStatus.SUCCESS;
  if (paidBeforeLedger && context.cause !== 'LEGACY_CLOSED') {
    if (payment.method === PaymentMethod.COD) {
      // COD SUCCESS cũ trên đơn hủy: không có dữ liệu để kết luận, giữ nguyên cho người xem.
      if (await isUnproven(tx, payment)) {
        return payment.status;
      }
    } else if (money.proven < BigInt(payment.amount)) {
      // Còn thiếu chứng từ, nên chưa kết luận được là đã hết nợ.
      return PaymentStatus.REFUND_PENDING;
    }
  }
  return money.refunded > 0n ? PaymentStatus.REFUNDED : PaymentStatus.CLOSED;
}

async function settleActiveOrder(
  tx: Tx,
  order: MoneyOrder,
  money: OrderMoney,
  context: MoneyContext,
): Promise<void> {
  const { payment } = order;
  const due = BigInt(payment?.amount ?? order.totalPrice);
  const channel =
    money.codInUse > 0n
      ? SettlementChannel.COD_REMITTANCE
      : SettlementChannel.CUSTOMER_TRANSFER;

  if (money.codInUse > 0n && money.inUse > money.codInUse) {
    throw new ConflictException(
      'Đơn đã có tiền ở kênh khác. Nếu khách thật sự trả hai lần, hãy dùng thao tác xác nhận trả hai lần',
    );
  }
  if (money.codInUse > due) {
    throw new ConflictException('Tiền thu hộ vượt số tiền phải thu của đơn');
  }

  if (!payment) {
    if (money.inUse === due) {
      const created = await tx.payment.create({
        data: {
          orderId: order.id,
          amount: order.totalPrice,
          method: PaymentMethod.BANK_TRANSFER,
          status: PaymentStatus.PENDING,
        },
        include: { cutoverState: true },
      });
      await changeStatus(
        tx,
        order,
        created,
        PaymentStatus.SUCCESS,
        channel,
        money,
        context,
      );
    }
    return;
  }

  if (payment.status === PaymentStatus.SUCCESS) {
    if (await isUnproven(tx, payment)) {
      // Đơn xác nhận trước khi có sổ: nhập bổ sung giao dịch không làm mất trạng thái đã trả.
      return;
    }
    if (money.inUse >= due) {
      if (payment.settledVia !== channel) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { settledVia: channel },
        });
      }
      return;
    }
    assertMayBecomeUnpaid(order, payment);
    await changeStatus(
      tx,
      order,
      payment,
      PaymentStatus.PENDING,
      null,
      money,
      context,
    );
    return;
  }

  // Nhận thừa khi chưa SUCCESS thì chờ ADMIN chấp nhận tiền thừa.
  if (money.inUse === due) {
    await changeStatus(
      tx,
      order,
      payment,
      PaymentStatus.SUCCESS,
      channel,
      money,
      context,
    );
  }
}

/** Payment có từ trước khi có sổ và chưa đổi trạng thái lần nào: không có dữ liệu để kiểm. */
async function isUnproven(tx: Tx, payment: MoneyPayment): Promise<boolean> {
  if (!payment.cutoverState) {
    return false;
  }
  const changes = await tx.paymentStatusChange.count({
    where: { paymentId: payment.id },
  });
  return changes === 0;
}

function assertMayBecomeUnpaid(order: MoneyOrder, payment: MoneyPayment): void {
  if (payment.payoutId) {
    throw new ConflictException(
      'Đơn đã nằm trong đợt chi trả cho shop, không thể làm thiếu tiền của đơn',
    );
  }
  const handedOver =
    order.status === OrderStatus.SHIPPED ||
    order.status === OrderStatus.DELIVERED;
  if (handedOver && payment.method !== PaymentMethod.COD) {
    throw new ConflictException(
      'Đơn đã giao, không thể làm thiếu tiền của đơn chuyển khoản',
    );
  }
}

/** Thời điểm ngân hàng ghi có của giao dịch làm đơn đủ tiền. */
function paidAtOf(money: OrderMoney, due: bigint): Date {
  let received = 0n;
  let last = new Date();
  for (const allocation of money.allocations.filter((a) => a.inUse > 0n)) {
    received += allocation.inUse;
    last = allocation.receivedAt;
    if (received >= due) {
      break;
    }
  }
  return last;
}

async function changeStatus(
  tx: Tx,
  order: MoneyOrder,
  payment: MoneyPayment,
  next: PaymentStatus,
  settledVia: SettlementChannel | null,
  money: OrderMoney,
  context: MoneyContext,
): Promise<void> {
  if (payment.status === next) {
    return;
  }
  const data: Prisma.PaymentUncheckedUpdateManyInput = {
    status: next,
    settledVia,
  };
  if (next === PaymentStatus.SUCCESS) {
    const rate =
      order.items[0]?.productVariant?.product?.shop?.commissionRate ?? 0.05;
    const split = calculateSplitAmounts(order.totalPrice, rate);
    data.commissionFee = split.commissionFee;
    data.shopNetAmount = split.shopNetAmount;
    data.paidAt = paidAtOf(money, BigInt(payment.amount));
  } else if (next === PaymentStatus.PENDING) {
    data.paidAt = null;
  } else if (next === PaymentStatus.REFUNDED) {
    data.refundedAt = context.refundId
      ? (
          await tx.refund.findUniqueOrThrow({
            where: { id: context.refundId },
            select: { transferredAt: true },
          })
        ).transferredAt
      : new Date();
  } else if (payment.status === PaymentStatus.REFUNDED) {
    data.refundedAt = null;
  }

  const changed = await tx.payment.updateMany({
    where: { id: payment.id, status: payment.status },
    data,
  });
  if (changed.count !== 1) {
    throw new ConflictException(
      'Thanh toán của đơn vừa thay đổi, vui lòng tải lại và thử lại',
    );
  }
  await tx.paymentStatusChange.create({
    data: {
      id: randomUUID(),
      paymentId: payment.id,
      fromStatus: payment.status,
      toStatus: next,
      cause: context.cause,
      receiptId: context.cause.startsWith('RECEIPT_')
        ? context.receiptId
        : null,
      refundId: context.cause.startsWith('REFUND_') ? context.refundId : null,
      receivedTotal: money.inUse,
      refundOutstanding: money.owed - money.refunded,
      note: context.note ?? null,
      actorId: context.actorId,
    },
  });
}

/** Chạy ngay các kiểm tra lúc COMMIT, để lỗi hiện ra khi còn trong transaction. */
export async function checkMoneyConstraints(tx: Tx): Promise<void> {
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
}

/** Đơn vừa chuyển sang CANCELLED: ghi nghĩa vụ hoàn và đóng Payment, trong cùng transaction hủy. */
export async function settleCancelledOrder(
  tx: Tx,
  orderId: string,
  actorId: string,
): Promise<OrderMoney> {
  const money = await recalculateOrder(tx, orderId, {
    actorId,
    cause: 'ORDER_CANCELLED',
  });
  await checkMoneyConstraints(tx);
  return money;
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { meta } = error as { meta?: unknown };
  return `${error.message} ${JSON.stringify(meta ?? {})}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * Mọi thao tác tiền chạy qua đây: READ COMMITTED, kiểm tra sổ trước khi COMMIT, chạy lại trọn
 * transaction khi deadlock, hết giờ chờ hoặc trùng khóa. Trùng khóa ở lần gửi lại thì lần chạy sau
 * đọc thấy kết quả đã có.
 */
export async function runMoneyTransaction<T>(
  prisma: PrismaService,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const result = await work(tx);
          await checkMoneyConstraints(tx);
          return result;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: TRANSACTION_TIMEOUT_MS,
        },
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      const text = errorText(error);
      const deadlock = /40P01|deadlock detected/i.test(text);
      if (deadlock) {
        logger.warn('Deadlock trong thao tác tiền: kiểm tra lại thứ tự khóa');
      }
      const retryable =
        deadlock || isRetryablePrismaError(error) || isUniqueViolation(error);
      if (retryable && attempt < MAX_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.random() * 50 * attempt),
        );
        continue;
      }
      throwMoneyError(error, text, retryable);
    }
  }
}

function throwMoneyError(
  error: unknown,
  text: string,
  retryable: boolean,
): never {
  if (/money is inconsistent/.test(text)) {
    logger.error(`Sổ tiền không khớp, đã rollback: ${text}`);
    throw new InternalServerErrorException(
      'Dữ liệu tiền của đơn không khớp nên chưa có gì được ghi. Vui lòng báo kỹ thuật',
    );
  }
  if (retryable) {
    throw new ConflictException(
      'Hệ thống đang bận hoặc dữ liệu vừa được ghi bởi yêu cầu khác, vui lòng tải lại và thử lại',
    );
  }
  if (/23514|check_violation/.test(text)) {
    logger.warn(`Database từ chối thao tác tiền: ${text}`);
    throw new ConflictException(
      'Dữ liệu tiền vừa thay đổi, vui lòng tải lại và thử lại',
    );
  }
  handlePrismaError(error);
}

/** `bigint` trong phản hồi API trả về dạng chuỗi; `Date` giữ nguyên để Nest đổi sang ISO. */
export function toMoneyJson<T>(value: T): MoneyJson<T> {
  if (typeof value === 'bigint') {
    return value.toString() as MoneyJson<T>;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => toMoneyJson(item)) as MoneyJson<T>;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, toMoneyJson(item)]),
    ) as MoneyJson<T>;
  }
  return value as MoneyJson<T>;
}

export type MoneyJson<T> = T extends bigint
  ? string
  : T extends Date
    ? Date
    : T extends (infer U)[]
      ? MoneyJson<U>[]
      : T extends object
        ? { [K in keyof T]: MoneyJson<T[K]> }
        : T;
