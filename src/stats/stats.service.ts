import {
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { OrderStatus, ShopStatus } from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { QueryStatsDto } from './dto/query-stats.dto';
import { StatsPeriod, resolveStatsPeriod } from './stats-period';
import {
  RevenueRow,
  StatsScope,
  TOP_PRODUCTS_LIMIT,
  TopProductRow,
  orderPeriodWhere,
  orderScopeWhere,
  revenueSql,
  topProductsSql,
} from './stats-query';

/** SUM/COUNT của PostgreSQL trả bigint; đổi sang number và từ chối giá trị vượt Number an toàn. */
export function toSafeNumber(
  value: bigint | number | null | undefined,
): number {
  if (value === null || value === undefined) return 0;
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new InternalServerErrorException(
      'Giá trị thống kê vượt quá giới hạn số an toàn',
    );
  }
  return result;
}

type OrdersByStatus = Record<OrderStatus, number>;

function emptyOrdersByStatus(): OrdersByStatus {
  return Object.fromEntries(
    Object.values(OrderStatus).map((status) => [status, 0]),
  ) as OrdersByStatus;
}

@Injectable()
export class StatsService {
  constructor(private readonly prisma: PrismaService) {}

  // GET /admin/stats: toàn sàn.
  async getAdminStats(query: QueryStatsDto, now: Date = new Date()) {
    const period = resolveStatsPeriod(query, now);
    const data = await this.buildStats({}, period);
    return {
      message: 'Lấy thống kê toàn sàn thành công',
      data: { scope: { type: 'PLATFORM' as const }, ...data },
    };
  }

  // GET /seller/stats: chỉ shop ACTIVE của chính người gọi (shop lấy theo actor, không theo query).
  async getSellerStats(
    userId: string,
    query: QueryStatsDto,
    now: Date = new Date(),
  ) {
    // Kiểm tra khoảng thời gian trước: query sai trả 400 mà không cần đọc DB.
    const period = resolveStatsPeriod(query, now);
    const shop = await this.prisma.shop.findUnique({
      where: { userId },
      select: { id: true, name: true, status: true },
    });
    // Cùng quy ước với các Seller API khác: không có shop hoặc shop chưa ACTIVE → 403.
    if (!shop || shop.status !== ShopStatus.ACTIVE) {
      throw new ForbiddenException(
        'Bạn cần sở hữu một cửa hàng đã kích hoạt để xem thống kê',
      );
    }
    const data = await this.buildStats({ shopId: shop.id }, period);
    return {
      message: 'Lấy thống kê cửa hàng thành công',
      data: {
        scope: { type: 'SHOP' as const, shopId: shop.id, shopName: shop.name },
        ...data,
      },
    };
  }

  /**
   * Bốn truy vấn chạy song song, không bọc transaction: dashboard chấp nhận lệch nhỏ nếu
   * trạng thái đơn đổi đúng lúc đang đọc (xem báo cáo T4).
   */
  private async buildStats(scope: StatsScope, period: StatsPeriod) {
    try {
      const [totalOrders, statusGroups, revenueRows, topRows] =
        await Promise.all([
          this.prisma.order.count({ where: orderScopeWhere(scope) }),
          this.prisma.order.groupBy({
            by: ['status'],
            where: orderPeriodWhere(scope, period),
            _count: { _all: true },
          }),
          this.prisma.$queryRaw<RevenueRow[]>(revenueSql(scope, period)),
          this.prisma.$queryRaw<TopProductRow[]>(
            topProductsSql(scope, period, TOP_PRODUCTS_LIMIT),
          ),
        ]);

      const ordersByStatus = emptyOrdersByStatus();
      for (const group of statusGroups) {
        ordersByStatus[group.status] = group._count._all;
      }
      const newOrders = Object.values(ordersByStatus).reduce(
        (sum, count) => sum + count,
        0,
      );
      const revenue = revenueRows[0];

      return {
        period: {
          from: period.from,
          to: period.to,
          timezone: period.timezone,
          startsAt: period.startsAt ? period.startsAt.toISOString() : null,
          endsBefore: period.endsBefore.toISOString(),
          dateField: 'order.createdAt' as const,
        },
        summary: { totalOrders, newOrders },
        ordersByStatus,
        revenue: {
          currency: 'VND' as const,
          basis: 'DELIVERED_ORDER_ITEMS_GROSS' as const,
          deliveredGross: toSafeNumber(revenue?.deliveredGross),
          deliveredUnits: toSafeNumber(revenue?.deliveredUnits),
          inProgressGross: toSafeNumber(revenue?.inProgressGross),
          cancelledGross: toSafeNumber(revenue?.cancelledGross),
        },
        topProducts: topRows.map((row) => ({
          productId: row.productId,
          name: row.name,
          slug: row.slug,
          shop: { id: row.shopId, name: row.shopName },
          quantitySold: toSafeNumber(row.quantitySold),
          grossAmount: toSafeNumber(row.grossAmount),
          orderCount: toSafeNumber(row.orderCount),
        })),
      };
    } catch (error) {
      if (error instanceof InternalServerErrorException) throw error;
      handlePrismaError(error);
    }
  }
}
