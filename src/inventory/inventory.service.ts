import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '../../generated/prisma';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { AdjustStockDto } from './dto/adjust-stock.dto';
import {
  INVENTORY_DEFAULT_PAGE_SIZE,
  INVENTORY_MAX_PAGE_SIZE,
  MAX_STOCK_PER_VARIANT,
  STOCK_COLUMN_MAX,
} from './inventory.constants';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  // 1. Người bán xem tồn kho các biến thể thuộc shop của mình
  async getShopInventory(
    userId: string,
    query: { page?: number; limit?: number },
  ) {
    const page = Math.max(1, Math.floor(Number(query.page)) || 1);
    const limit = Math.min(
      INVENTORY_MAX_PAGE_SIZE,
      Math.max(
        1,
        Math.floor(Number(query.limit)) || INVENTORY_DEFAULT_PAGE_SIZE,
      ),
    );
    const skip = (page - 1) * limit;

    const shop = await this.prisma.shop.findUnique({ where: { userId } });
    if (!shop || shop.status !== 'ACTIVE') {
      throw new ForbiddenException(
        'Bạn cần sở hữu một cửa hàng đã kích hoạt để xem tồn kho',
      );
    }

    // Chỉ lấy biến thể thuộc shop của người gọi (cách ly dữ liệu giữa các shop).
    const where: Prisma.ProductVariantWhereInput = {
      product: { shopId: shop.id },
    };

    try {
      const [variants, total] = await Promise.all([
        this.prisma.productVariant.findMany({
          where,
          skip,
          take: limit,
          select: {
            id: true,
            sku: true,
            price: true,
            status: true,
            product: { select: { id: true, name: true, status: true } },
            size: { select: { id: true, name: true, code: true } },
            color: { select: { id: true, name: true, hexCode: true } },
            inventory: { select: { stock: true, updatedAt: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
        this.prisma.productVariant.count({ where }),
      ]);

      return {
        message: 'Lấy danh sách tồn kho của cửa hàng thành công',
        data: variants.map((variant) => ({
          productVariantId: variant.id,
          sku: variant.sku,
          price: variant.price,
          status: variant.status,
          product: variant.product,
          size: variant.size,
          color: variant.color,
          stock: variant.inventory?.stock ?? 0,
          stockUpdatedAt: variant.inventory?.updatedAt ?? null,
        })),
        meta: {
          total,
          page,
          lastPage: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  // 2. Người bán nhập thêm hoặc giảm tồn kho của một biến thể
  async adjustStock(userId: string, variantId: string, dto: AdjustStockDto) {
    await this.verifyVariantOwnership(userId, variantId);

    let stock: number;
    try {
      stock =
        dto.delta > 0
          ? await this.increaseStock(variantId, dto.delta)
          : await this.decreaseStock(variantId, -dto.delta);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      handlePrismaError(error);
    }

    // TODO: khi có bảng stock_movements, ghi lịch sử xuất nhập kho vào đó
    this.logger.log(
      `Điều chỉnh tồn kho: user=${userId} variant=${variantId} delta=${dto.delta} stock=${stock}`,
    );

    return {
      message: 'Cập nhật tồn kho thành công',
      data: { productVariantId: variantId, stock },
    };
  }

  /**
   * 3. Trừ kho cho một dòng của đơn hàng. PHẢI gọi bên trong transaction tạo
   * đơn (truyền `tx`), để đơn hàng và việc trừ kho cùng thành công hoặc cùng
   * bị hủy.
   *
   * Câu lệnh sinh ra: UPDATE inventories SET stock = stock - q
   *                   WHERE product_variant_id = ? AND stock >= q
   * PostgreSQL khóa dòng khi UPDATE, nên hai đơn cùng mua sản phẩm cuối cùng
   * thì chỉ một đơn khớp điều kiện `stock >= q`. Đây là chốt chặn overselling.
   *
   * @returns true nếu trừ được; false nếu không đủ hàng (hoặc chưa có bản ghi).
   */
  async deductStock(
    tx: TxClient,
    variantId: string,
    quantity: number,
  ): Promise<boolean> {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error(`Số lượng trừ kho không hợp lệ: ${quantity}`);
    }

    const result = await tx.inventory.updateMany({
      where: { productVariantId: variantId, stock: { gte: quantity } },
      data: { stock: { decrement: quantity } },
    });
    return result.count === 1;
  }

  // Hàm phụ trợ: người gọi phải là chủ của shop (đang hoạt động) chứa biến thể
  private async verifyVariantOwnership(userId: string, variantId: string) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      select: {
        id: true,
        product: {
          select: { shop: { select: { userId: true, status: true } } },
        },
      },
    });

    if (!variant) {
      throw new NotFoundException(
        `Không tìm thấy biến thể sản phẩm với ID: ${variantId}`,
      );
    }
    if (variant.product.shop.userId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền chỉnh sửa tồn kho của cửa hàng khác',
      );
    }
    if (variant.product.shop.status !== 'ACTIVE') {
      throw new ForbiddenException(
        'Cửa hàng của bạn cần được kích hoạt để chỉnh sửa tồn kho',
      );
    }
  }

  /** Cộng kho. Tạo bản ghi inventory nếu biến thể chưa có. */
  private async increaseStock(
    variantId: string,
    amount: number,
  ): Promise<number> {
    // Thử tối đa 2 lần: lần 2 chỉ xảy ra khi một request khác vừa tạo bản
    // ghi inventory đúng lúc request này cũng định tạo.
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const updated = await this.prisma.inventory.updateMany({
        where: {
          productVariantId: variantId,
          stock: { lte: MAX_STOCK_PER_VARIANT - amount },
        },
        data: { stock: { increment: amount } },
      });
      if (updated.count === 1) {
        return this.readStock(variantId);
      }

      // Không cập nhật được: hoặc chưa có bản ghi, hoặc vượt giới hạn.
      try {
        const created = await this.prisma.inventory.create({
          data: { productVariantId: variantId, stock: amount },
          select: { stock: true },
        });
        return created.stock;
      } catch (error) {
        const rowAlreadyExists =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!rowAlreadyExists) throw error;
      }
    }

    throw new BadRequestException(
      `Tồn kho của một biến thể không được vượt quá ${MAX_STOCK_PER_VARIANT}`,
    );
  }

  /** Trừ kho khi người bán điều chỉnh giảm. Không cho tồn kho xuống dưới 0. */
  private async decreaseStock(
    variantId: string,
    amount: number,
  ): Promise<number> {
    const updated = await this.prisma.inventory.updateMany({
      where: { productVariantId: variantId, stock: { gte: amount } },
      data: { stock: { decrement: amount } },
    });
    if (updated.count === 0) {
      throw new BadRequestException(
        'Tồn kho hiện tại không đủ để giảm số lượng này',
      );
    }
    return this.readStock(variantId);
  }

  private async readStock(variantId: string): Promise<number> {
    const inventory = await this.prisma.inventory.findUnique({
      where: { productVariantId: variantId },
      select: { stock: true },
    });
    return inventory?.stock ?? 0;
  }

  /**
   * Hoàn kho khi hủy đơn. PHẢI gọi bên trong transaction (truyền `tx`) để việc
   * đổi trạng thái đơn / ghi lý do hủy và cộng lại tồn kho cùng thành công
   * hoặc cùng rollback.
   */
  async restoreStock(
    tx: TxClient,
    variantId: string,
    quantity: number,
  ): Promise<void> {
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > STOCK_COLUMN_MAX
    ) {
      // Số lượng đến từ order_items.quantity (int4, > 0); giá trị khác là lỗi lập trình.
      throw new Error(`Số lượng hoàn kho không hợp lệ: ${quantity}`);
    }

    const increment = () =>
      tx.inventory.updateMany({
        where: {
          productVariantId: variantId,
          stock: { gte: 0, lte: STOCK_COLUMN_MAX - quantity },
        },
        data: { stock: { increment: quantity } },
      });

    if ((await increment()).count === 1) return;

    const created = await tx.inventory.createMany({
      data: [{ productVariantId: variantId, stock: quantity }],
      skipDuplicates: true,
    });
    if (created.count === 1) return;

    if ((await increment()).count === 1) return;

    const current = await tx.inventory.findUnique({
      where: { productVariantId: variantId },
      select: { stock: true },
    });
    this.logger.warn(
      `Từ chối hoàn kho: variant=${variantId} quantity=${quantity} stock=${current?.stock ?? 'không có dòng'} limit=${STOCK_COLUMN_MAX}`,
    );
    if (!current) {
      throw new ConflictException(
        'Dòng tồn kho của biến thể vừa bị xóa trong lúc hoàn kho. Thao tác đã bị hủy, không có thay đổi nào được ghi; hãy thử lại.',
      );
    }
    if (current.stock < 0) {
      throw new ConflictException(
        `Tồn kho hiện tại của biến thể đang âm (${current.stock}), dữ liệu bất thường. Thao tác đã bị hủy, không có thay đổi nào được ghi.`,
      );
    }
    throw new ConflictException(
      `Không thể hoàn ${quantity} sản phẩm vào kho: tồn kho hiện tại (${current.stock}) cộng số hoàn sẽ vượt giới hạn kỹ thuật ${STOCK_COLUMN_MAX} của cột tồn kho. Thao tác đã bị hủy, không có thay đổi nào được ghi.`,
    );
  }
}
