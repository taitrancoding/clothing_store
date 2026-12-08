import { OrderStatus, Prisma } from '../../generated/prisma';
import type { StatsPeriod } from './stats-period';

/**
 * Phạm vi thống kê. `shopId` luôn lấy từ shop của actor đã xác thực (SellerStats), không
 * bao giờ từ query của client. Không có shopId = toàn sàn (chỉ ADMIN).
 */
export interface StatsScope {
  shopId?: string;
}

/** Doanh thu gộp chỉ tính đơn đã giao (quyết định nghiệp vụ T4). */
export const REVENUE_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.DELIVERED,
];
/** Giá trị đơn chưa hoàn tất, trả riêng để tham khảo, không cộng vào doanh thu. */
export const IN_PROGRESS_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.PROCESSING,
  OrderStatus.SHIPPED,
];
export const CANCELLED_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CANCELLED,
];

export const TOP_PRODUCTS_LIMIT = 10;

/**
 * Đơn thuộc phạm vi: toàn sàn, hoặc đơn có ÍT NHẤT MỘT dòng hàng thuộc shop. Order có thể
 * chứa hàng của nhiều shop, nên không dùng điều kiện ở cấp Order (không có shopId trên Order).
 * Đếm bằng order.count/groupBy với `some` nên mỗi đơn chỉ được đếm một lần.
 */
export function orderScopeWhere(scope: StatsScope): Prisma.OrderWhereInput {
  return scope.shopId
    ? {
        items: {
          some: { productVariant: { product: { shopId: scope.shopId } } },
        },
      }
    : {};
}

export function orderPeriodWhere(
  scope: StatsScope,
  period: StatsPeriod,
): Prisma.OrderWhereInput {
  return {
    ...orderScopeWhere(scope),
    createdAt: {
      ...(period.startsAt ? { gte: period.startsAt } : {}),
      lt: period.endsBefore,
    },
  };
}

/**
 * Điều kiện chung của các truy vấn SQL trên order_items (alias oi/o/p). Mọi giá trị động
 * đều là tham số ($1, $2...), không nối chuỗi.
 *
 * created_at là TIMESTAMP(3) không múi giờ, Prisma lưu theo giờ UTC. Tham số được ép về
 * timestamptz rồi đổi sang giờ UTC, nên kết quả không phụ thuộc TimeZone của phiên PostgreSQL.
 */
function itemConditions(scope: StatsScope, period: StatsPeriod): Prisma.Sql {
  const start = period.startsAt
    ? Prisma.sql`AND o.created_at >= (${period.startsAt.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
    : Prisma.empty;
  const shop = scope.shopId
    ? Prisma.sql`AND p.shop_id = ${scope.shopId}`
    : Prisma.empty;
  return Prisma.sql`o.created_at < (${period.endsBefore.toISOString()}::timestamptz AT TIME ZONE 'UTC') ${start} ${shop}`;
}

const ITEM_JOINS = Prisma.sql`
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  JOIN product_variants pv ON pv.id = oi.product_variant_id
  JOIN products p ON p.id = pv.product_id`;

function statusIn(statuses: readonly OrderStatus[]): Prisma.Sql {
  return Prisma.sql`o.status::text IN (${Prisma.join([...statuses])})`;
}

export interface RevenueRow {
  deliveredGross: bigint | number | null;
  deliveredUnits: bigint | number | null;
  inProgressGross: bigint | number | null;
  cancelledGross: bigint | number | null;
}

/**
 * Một dòng kết quả: tổng (giá snapshot × số lượng) của các dòng hàng trong phạm vi, tách
 * theo nhóm trạng thái đơn. KHÔNG dùng orders.total_price (có thể gồm hàng của shop khác).
 * price::bigint để phép nhân không tràn INTEGER.
 */
export function revenueSql(scope: StatsScope, period: StatsPeriod): Prisma.Sql {
  return Prisma.sql`
SELECT
  COALESCE(SUM(oi.price::bigint * oi.quantity) FILTER (WHERE ${statusIn(REVENUE_ORDER_STATUSES)}), 0)::bigint AS "deliveredGross",
  COALESCE(SUM(oi.quantity) FILTER (WHERE ${statusIn(REVENUE_ORDER_STATUSES)}), 0)::bigint AS "deliveredUnits",
  COALESCE(SUM(oi.price::bigint * oi.quantity) FILTER (WHERE ${statusIn(IN_PROGRESS_ORDER_STATUSES)}), 0)::bigint AS "inProgressGross",
  COALESCE(SUM(oi.price::bigint * oi.quantity) FILTER (WHERE ${statusIn(CANCELLED_ORDER_STATUSES)}), 0)::bigint AS "cancelledGross"
${ITEM_JOINS}
WHERE ${itemConditions(scope, period)}`;
}

export interface TopProductRow {
  productId: string;
  name: string;
  slug: string;
  shopId: string;
  shopName: string;
  quantitySold: bigint | number;
  grossAmount: bigint | number;
  orderCount: bigint | number;
}

/**
 * Top sản phẩm theo số lượng bán trong các đơn tính doanh thu (DELIVERED). Gộp các biến thể
 * về sản phẩm. Tên/slug là giá trị HIỆN TẠI của sản phẩm: schema không lưu snapshot tên.
 * Thứ tự ổn định: số lượng giảm dần, giá trị giảm dần, id tăng dần.
 */
export function topProductsSql(
  scope: StatsScope,
  period: StatsPeriod,
  limit: number,
): Prisma.Sql {
  return Prisma.sql`
SELECT
  p.id AS "productId",
  p.name AS "name",
  p.slug AS "slug",
  s.id AS "shopId",
  s.name AS "shopName",
  SUM(oi.quantity)::bigint AS "quantitySold",
  SUM(oi.price::bigint * oi.quantity)::bigint AS "grossAmount",
  COUNT(DISTINCT o.id)::bigint AS "orderCount"
${ITEM_JOINS}
  JOIN shops s ON s.id = p.shop_id
WHERE ${statusIn(REVENUE_ORDER_STATUSES)} AND ${itemConditions(scope, period)}
GROUP BY p.id, p.name, p.slug, s.id, s.name
ORDER BY "quantitySold" DESC, "grossAmount" DESC, p.id ASC
LIMIT ${limit}`;
}
