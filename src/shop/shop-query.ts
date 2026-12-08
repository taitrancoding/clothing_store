import { Prisma } from '../../generated/prisma';
import type { QueryAdminShopsDto } from './dto/query-admin-shops.dto';

export const PUBLIC_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  logo: true,
  description: true,
  createdAt: true,
} satisfies Prisma.ShopSelect;

/**
 * Dữ liệu cho trang Admin quản lý shop (GET /shops/admin). Chủ shop chỉ có id và tên:
 * Admin xem chi tiết người dùng qua GET /users/:id nếu cần, không trả email/phone ở đây.
 */
export const ADMIN_SHOP_LIST_SELECT = {
  id: true,
  name: true,
  slug: true,
  logo: true,
  description: true,
  status: true,
  commissionRate: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, fullName: true } },
} satisfies Prisma.ShopSelect;

/** Mới nhất trước; id là khóa phụ để thứ tự ổn định giữa các trang khi createdAt trùng nhau. */
export const ADMIN_SHOP_SORT_ORDER: Prisma.ShopOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

/** status và search cùng nằm trong một object nên Prisma kết hợp bằng AND. */
export function buildAdminShopWhere(
  query: Pick<QueryAdminShopsDto, 'status' | 'search'>,
): Prisma.ShopWhereInput {
  const where: Prisma.ShopWhereInput = {};
  if (query.status) where.status = query.status;
  if (query.search) {
    where.name = { contains: query.search, mode: 'insensitive' };
  }
  return where;
}

export const RESERVED_SHOP_SLUGS: readonly string[] = ['me', 'admin'];

export function isReservedShopSlug(slug: string): boolean {
  return RESERVED_SHOP_SLUGS.includes(slug);
}

/** Slug do slugify (lower, strict) sinh ra: chữ thường, số, gạch nối. */
export const SHOP_SLUG_MAX_LENGTH = 255;
const SHOP_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isWellFormedShopSlug(slug: string): boolean {
  return slug.length <= SHOP_SLUG_MAX_LENGTH && SHOP_SLUG_PATTERN.test(slug);
}
