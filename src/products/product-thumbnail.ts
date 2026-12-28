import { Prisma } from '../../generated/prisma';

/**
 * Ảnh đại diện của sản phẩm cho giỏ hàng và đơn hàng: tối đa một ảnh.
 * Ảnh chính (primarySlot = 1) đứng trước; PostgreSQL xếp NULL cuối khi ASC, nên sản phẩm không có
 * ảnh chính sẽ lấy ảnh có sortOrder nhỏ nhất. Sản phẩm chưa có ảnh → mảng rỗng.
 *
 * Đây là ảnh HIỆN TẠI của sản phẩm, không phải bản chụp lúc đặt hàng (giống tên sản phẩm).
 */
export const PRODUCT_THUMBNAIL = {
  select: {
    id: true,
    productId: true,
    url: true,
    alt: true,
    sortOrder: true,
    primarySlot: true,
  },
  orderBy: [{ primarySlot: 'asc' }, { sortOrder: 'asc' }],
  take: 1,
} satisfies Prisma.Product$imagesArgs;
