import {
  Prisma,
  ProductStatus,
  ShopStatus,
  VariantStatus,
} from '../../generated/prisma';
import type { ProductSort, QueryProductsDto } from './dto/query-products.dto';

export function publicProductWhere(): Prisma.ProductWhereInput {
  return {
    status: ProductStatus.ACTIVE,
    shop: { status: ShopStatus.ACTIVE },
  };
}

export function buildProductListWhere(
  query: Pick<
    QueryProductsDto,
    'search' | 'categoryId' | 'brandId' | 'shopId' | 'minPrice' | 'maxPrice'
  >,
): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = publicProductWhere();

  if (query.categoryId) where.categoryId = query.categoryId;
  if (query.brandId) where.brandId = query.brandId;
  if (query.shopId) where.shopId = query.shopId;
  if (query.search) {
    where.name = { contains: query.search, mode: 'insensitive' };
  }

  const hasMin = query.minPrice !== undefined;
  const hasMax = query.maxPrice !== undefined;
  if (hasMin || hasMax) {
    where.variants = {
      some: {
        status: VariantStatus.ACTIVE,
        price: {
          ...(hasMin ? { gte: query.minPrice } : {}),
          ...(hasMax ? { lte: query.maxPrice } : {}),
        },
      },
    };
  }
  return where;
}

/** Thêm id làm khóa phụ để thứ tự ổn định giữa các trang khi giá trị chính trùng nhau. */
export const PRODUCT_SORT_ORDER: Readonly<
  Record<ProductSort, Prisma.ProductOrderByWithRelationInput[]>
> = {
  newest: [{ createdAt: 'desc' }, { id: 'desc' }],
  name_asc: [{ name: 'asc' }, { id: 'asc' }],
  name_desc: [{ name: 'desc' }, { id: 'desc' }],
};

/** Giữ nguyên dữ liệu trả về của GET /products như trước T2 (frontend đang dùng). */
export const PRODUCT_LIST_INCLUDE = {
  category: true,
  brand: true,
  images: { orderBy: { sortOrder: 'asc' } },
  shop: { select: { id: true, name: true, slug: true } },
  variants: true,
} satisfies Prisma.ProductInclude;

export const PRODUCT_DETAIL_SELECT = {
  id: true,
  shopId: true,
  name: true,
  slug: true,
  description: true,
  price: true,
  status: true,
  categoryId: true,
  brandId: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  brand: { select: { id: true, name: true, slug: true, logo: true } },
  shop: { select: { id: true, name: true, slug: true, logo: true } },
  images: {
    select: {
      id: true,
      productId: true,
      url: true,
      alt: true,
      sortOrder: true,
      primarySlot: true,
    },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
  variants: {
    where: { status: VariantStatus.ACTIVE },
    select: {
      id: true,
      productId: true,
      sku: true,
      price: true,
      status: true,
      sizeId: true,
      colorId: true,
      size: { select: { id: true, code: true, name: true } },
      color: { select: { id: true, code: true, name: true, hexCode: true } },
    },
    orderBy: [{ price: 'asc' }, { sku: 'asc' }],
  },
} satisfies Prisma.ProductSelect;

export const PRODUCT_MANAGE_INCLUDE = {
  category: true,
  brand: true,
  images: { orderBy: { sortOrder: 'asc' } },
  variants: { include: { size: true, color: true } },
} satisfies Prisma.ProductInclude;

/** Slug do slugify (lower, strict) sinh ra: chữ thường, số, gạch nối. */
export const PRODUCT_SLUG_MAX_LENGTH = 200;
const PRODUCT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isWellFormedProductSlug(slug: string): boolean {
  return (
    slug.length <= PRODUCT_SLUG_MAX_LENGTH && PRODUCT_SLUG_PATTERN.test(slug)
  );
}
