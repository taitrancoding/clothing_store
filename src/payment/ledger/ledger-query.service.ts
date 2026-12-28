import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  PAYMENT_ISSUE_GROUPS,
  PaymentIssueGroup,
  PaymentIssuesQueryDto,
  ReceiptsQueryDto,
} from './ledger.dto';
import { readOrderMoney, toMoneyJson } from './money-ledger';
import { normalizeReference } from './payment-ledger.service';

const DEFAULT_LIMIT = 20;
/** COD đã giao quá số ngày này mà chưa có tiền thì cần đối soát với đơn vị vận chuyển. */
const COD_OVERDUE_DAYS = 7;

/** Tiền của từng đơn, tính từ sổ. */
const ORDER_MONEY = Prisma.sql`
  WITH allocation_money AS (
    SELECT a.order_id, sum(allocation_in_use(a.id)) AS in_use, sum(allocation_liability(a.id)) AS owed,
           sum(allocation_in_use(a.id) + allocation_liability(a.id) + allocation_moved(a.id)) AS proven
      FROM payment_receipt_allocations a GROUP BY a.order_id
  ), refund_money AS (
    SELECT a.order_id, coalesce(sum(f.amount) FILTER (WHERE f.status = 'SUCCEEDED'), 0) AS refunded,
           coalesce(sum(f.amount) FILTER (WHERE f.status = 'INITIATED'), 0) AS initiated,
           min(f.initiated_at) FILTER (WHERE f.status = 'INITIATED') AS waiting_since
      FROM refunds f JOIN refund_liabilities l ON l.id = f.liability_id
      JOIN payment_receipt_allocations a ON a.id = l.allocation_id GROUP BY a.order_id
  ), m AS (
    SELECT o.id AS order_id, o."userId" AS customer_id, o.status AS order_status, o.updated_at,
           p.status AS payment_status, p.method, p.settled_via, p.receiving_snapshot_at,
           coalesce(p.amount, o.total_price)::numeric AS due,
           coalesce(am.in_use, 0) AS in_use, coalesce(am.owed, 0) AS owed, coalesce(am.proven, 0) AS proven,
           coalesce(rm.refunded, 0) AS refunded, coalesce(rm.initiated, 0) AS initiated, rm.waiting_since,
           coalesce(c.payment_status = 'SUCCESS', false) AS paid_before_ledger,
           (c.payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payment_status_changes h WHERE h.payment_id = p.id)) AS unproven
      FROM orders o LEFT JOIN "Payment" p ON p."orderId" = o.id
      LEFT JOIN payment_cutover_states c ON c.payment_id = p.id
      LEFT JOIN allocation_money am ON am.order_id = o.id
      LEFT JOIN refund_money rm ON rm.order_id = o.id
  )`;

type OrderGroup = Exclude<PaymentIssueGroup, 'ADJUSTED' | 'UNALLOCATED'>;

const ORDER_GROUPS: Record<OrderGroup, Prisma.Sql> = {
  REFUND_DUE: Prisma.sql`m.owed - m.refunded - m.initiated > 0`,
  REFUND_IN_PROGRESS: Prisma.sql`m.initiated > 0`,
  UNVERIFIED: Prisma.sql`m.order_status = 'CANCELLED' AND m.paid_before_ledger AND m.method <> 'COD'
    AND m.payment_status IN ('SUCCESS', 'REFUND_PENDING') AND m.proven < m.due`,
  SHORT: Prisma.sql`m.order_status <> 'CANCELLED' AND m.method IS DISTINCT FROM 'COD' AND m.in_use > 0
    AND m.in_use < m.due AND NOT (m.unproven AND m.payment_status = 'SUCCESS')`,
  EXCESS_TO_REVIEW: Prisma.sql`m.order_status <> 'CANCELLED' AND m.in_use > m.due`,
  AWAITING_CHECK: Prisma.sql`m.order_status = 'CANCELLED' AND m.method = 'BANK_TRANSFER' AND m.proven = 0
    AND m.receiving_snapshot_at IS NOT NULL AND m.payment_status IN ('PENDING', 'CLOSED')`,
  COD_REVIEW: Prisma.sql`m.method = 'COD' AND m.order_status <> 'CANCELLED' AND (
    (m.in_use > 0 AND m.in_use < m.due)
    OR (m.order_status = 'DELIVERED' AND m.payment_status = 'PENDING' AND m.in_use = 0
        AND m.updated_at < now() - make_interval(days => ${COD_OVERDUE_DAYS}::int)))
    OR (m.method = 'COD' AND m.order_status <> 'DELIVERED' AND m.payment_status = 'SUCCESS' AND m.unproven)`,
  PAID_TO_PROCESS: Prisma.sql`m.order_status = 'PENDING' AND m.payment_status = 'SUCCESS'`,
};

const UNALLOCATED = Prisma.sql`
  FROM payment_receipts r CROSS JOIN LATERAL (SELECT r.amount - receipt_committed(r.id) AS free) f
 WHERE r.voided_at IS NULL AND f.free > 0`;

const ORDER_MONEY_SELECT = {
  id: true,
  status: true,
  totalPrice: true,
  userId: true,
  payment: {
    select: {
      id: true,
      status: true,
      method: true,
      amount: true,
      settledVia: true,
      paidAt: true,
      refundedAt: true,
      paymentCode: true,
      statusChanges: { orderBy: { seq: 'asc' } },
    },
  },
  receiptAllocations: {
    orderBy: { allocatedAt: 'asc' },
    include: {
      receipt: true,
      sourceAdjustment: { select: { id: true, liabilityId: true } },
      liabilities: {
        orderBy: { createdAt: 'asc' },
        include: {
          adjustments: { orderBy: { createdAt: 'asc' } },
          refunds: { orderBy: { initiatedAt: 'asc' } },
        },
      },
    },
  },
  overpaymentAcceptances: { orderBy: { acceptedAt: 'asc' } },
  refundRecipients: { where: { supersededAt: null } },
} satisfies Prisma.OrderSelect;

@Injectable()
export class LedgerQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async orderMoney(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_MONEY_SELECT,
    });
    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }
    const money = await readOrderMoney(this.prisma, orderId);
    return {
      message: 'Lấy thông tin tiền của đơn thành công',
      data: toMoneyJson({
        ...order,
        totalPrice: BigInt(order.totalPrice),
        dueAmount: BigInt(order.payment?.amount ?? order.totalPrice),
        receivedAmount: money.inUse,
        owedAmount: money.owed - money.refunded,
        refundedAmount: money.refunded,
      }),
    };
  }

  async receipts(query: ReceiptsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const where: Prisma.PaymentReceiptWhereInput = {
      receivingBankAccountId: query.receivingBankAccountId,
      bankReference: query.bankReference
        ? normalizeReference(query.bankReference)
        : undefined,
      receivedAt: {
        gte: query.from ? new Date(query.from) : undefined,
        lt: query.to ? new Date(query.to) : undefined,
      },
      voidedAt:
        query.voided === undefined
          ? undefined
          : query.voided === 'true'
            ? { not: null }
            : null,
    };
    const [data, total, live] = await Promise.all([
      this.prisma.paymentReceipt.findMany({
        where,
        include: {
          allocations: true,
          customer: { select: { id: true, fullName: true, email: true } },
        },
        orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.paymentReceipt.count({ where }),
      // Tổng để so với sao kê theo ngày: chỉ giao dịch còn hiệu lực.
      this.prisma.paymentReceipt.aggregate({
        where: { AND: [where, { voidedAt: null }] },
        _sum: { amount: true },
      }),
    ]);
    return {
      message: 'Lấy danh sách giao dịch thành công',
      data: toMoneyJson(data),
      meta: {
        total,
        page,
        lastPage: Math.ceil(total / limit),
        totalAmount: (live._sum.amount ?? 0n).toString(),
      },
    };
  }

  /** Việc cần ADMIN xử lý. Mỗi lần gọi trả một nhóm, kèm số lượng của mọi nhóm. */
  async paymentIssues(query: PaymentIssuesQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const [counts, data] = await Promise.all([
      this.issueCounts(),
      this.issueRows(query.group, limit, (page - 1) * limit),
    ]);
    return {
      message: 'Lấy danh sách cần xử lý thành công',
      data,
      meta: {
        total: counts[query.group],
        page,
        lastPage: Math.ceil(counts[query.group] / limit),
        counts,
      },
    };
  }

  private async issueCounts(): Promise<Record<PaymentIssueGroup, number>> {
    const groups = Object.keys(ORDER_GROUPS) as OrderGroup[];
    const columns = groups.map(
      (group) =>
        Prisma.sql`count(*) FILTER (WHERE ${ORDER_GROUPS[group]})::int AS ${Prisma.raw(`"${group}"`)}`,
    );
    const [[orders], [unallocated], adjusted] = await Promise.all([
      this.prisma.$queryRaw<Record<OrderGroup, number>[]>(
        Prisma.sql`${ORDER_MONEY} SELECT ${Prisma.join(columns)} FROM m`,
      ),
      this.prisma.$queryRaw<{ count: number }[]>(
        Prisma.sql`SELECT count(*)::int AS count ${UNALLOCATED}`,
      ),
      this.prisma.refundLiabilityAdjustment.count({
        where: { kind: 'RECORDED_IN_ERROR' },
      }),
    ]);
    const counts = {
      ...orders,
      UNALLOCATED: unallocated.count,
      ADJUSTED: adjusted,
    };
    return Object.fromEntries(
      PAYMENT_ISSUE_GROUPS.map((group) => [group, counts[group]]),
    ) as Record<PaymentIssueGroup, number>;
  }

  private async issueRows(
    group: PaymentIssueGroup,
    limit: number,
    offset: number,
  ): Promise<unknown[]> {
    if (group === 'ADJUSTED') {
      return toMoneyJson(
        await this.prisma.refundLiabilityAdjustment.findMany({
          where: { kind: 'RECORDED_IN_ERROR' },
          include: {
            createdBy: { select: { id: true, fullName: true } },
            liability: {
              select: { allocation: { select: { orderId: true } } },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: limit,
          skip: offset,
        }),
      );
    }
    if (group === 'UNALLOCATED') {
      return this.prisma.$queryRaw<unknown[]>(Prisma.sql`
        SELECT r.id AS "receiptId", r.kind, r.bank_reference AS "bankReference", r.received_at AS "receivedAt",
               r.amount::text AS amount, f.free::text AS "unallocatedAmount", r.customer_id AS "customerId"
        ${UNALLOCATED} ORDER BY r.received_at DESC, r.id LIMIT ${limit} OFFSET ${offset}`);
    }
    return this.prisma.$queryRaw<unknown[]>(Prisma.sql`
      ${ORDER_MONEY}
      SELECT m.order_id AS "orderId", m.customer_id AS "customerId", m.order_status AS "orderStatus",
             m.payment_status AS "paymentStatus", m.method, m.settled_via AS "settledVia",
             m.due::text AS "dueAmount", m.in_use::text AS "receivedAmount",
             (m.owed - m.refunded)::text AS "owedAmount", m.refunded::text AS "refundedAmount",
             m.initiated::text AS "refundingAmount", m.waiting_since AS "refundWaitingSince"
        FROM m WHERE ${ORDER_GROUPS[group]}
       ORDER BY m.updated_at DESC, m.order_id LIMIT ${limit} OFFSET ${offset}`);
  }
}
