import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderStatus } from '../../generated/prisma';
import { Prisma } from '../../generated/prisma';
import { InventoryService } from '../inventory/inventory.service';
import { StockGateService } from '../inventory/stock-gate.service';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private prisma: PrismaService,
    private inventory: InventoryService,
    private stockGate: StockGateService,
  ) {}

  // Tạo đơn hàng từ giỏ hiện tại
  async createOrder(userId: string, dto: CreateOrderDto) {
    // kiểm tra giỏ hàng
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: {
        items: {
          include: {
            productVariant: {
              include: {
                product: {
                  select: { id: true, name: true, shopId: true },
                },
              },
            },
          },
        },
      },
    });

    if (!cart || cart.items.length == 0) {
      throw new BadRequestException(
        'Giỏ hàng của bạn đang trống, không thể đặt hàng',
      );
    }

    // Bước 1 — cổng chặn sớm trên Redis (xem StockGateService).
    // Redis chỉ giúp từ chối nhanh; quyết định cuối cùng về tồn kho nằm ở
    // câu UPDATE có điều kiện trong transaction bên dưới.
    const reservedItems: { variantId: string; quantity: number }[] = [];

    try {
      for (const cartItem of cart.items) {
        const variantId = cartItem.productVariantId;
        const quantity = cartItem.quantity;

        const reserved = await this.stockGate.reserve(variantId, quantity);
        if (!reserved) {
          throw new BadRequestException(
            `Sản phẩm "${cartItem.productVariant.product.name}" hiện đã hết hàng`,
          );
        }

        reservedItems.push({ variantId, quantity });
      }
    } catch (error) {
      // Trả lại những gì đã giữ cho các sản phẩm trước đó trong giỏ.
      await this.releaseReservedItems(reservedItems);

      if (error instanceof BadRequestException) {
        throw error;
      }
      this.logger.error(
        'Lỗi khi giữ tồn kho tạm trên Redis',
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadRequestException('Lỗi xử lý tồn kho tạm thời');
    }

    // Bước 2 — transaction DB (chốt chặn thật sự).
    // Ghi lại biến thể bị DB từ chối để xóa bộ đếm Redis đang sai của nó.
    let variantRejectedByDb: string | null = null;

    try {
      return await this.withOrderLock(userId, async (tx) => {
        for (const cartItem of cart.items) {
          const variantId = cartItem.productVariantId;
          const requestedQty = cartItem.quantity;
          const variantName = cartItem.productVariant.product.name;

          const deducted = await this.inventory.deductStock(
            tx,
            variantId,
            requestedQty,
          );
          if (!deducted) {
            variantRejectedByDb = variantId;
            throw new BadRequestException(
              `Sản phẩm ${variantName} hiện đã hết hàng`,
            );
          }
        }

        const itemsByShop = new Map<string, typeof cart.items>();
        for (const item of cart.items) {
          const shopId = item.productVariant.product.shopId;
          if (!itemsByShop.has(shopId)) {
            itemsByShop.set(shopId, []);
          }
          itemsByShop.get(shopId).push(item);
        }

        const createdOrders = [];

        for (const items of itemsByShop.values()) {
          let shopTotalPrice = 0;
          const orderItemsData = [];

          for (const cartItem of items) {
            const variant = cartItem.productVariant;
            const itemTotal = variant.price * cartItem.quantity;
            shopTotalPrice += itemTotal;

            orderItemsData.push({
              productVariantId: variant.id,
              quantity: cartItem.quantity,
              price: variant.price,
            });
          }
          const order = await tx.order.create({
            data: {
              userId,
              totalPrice: shopTotalPrice,
              receiverName: dto.receiverName,
              phone: dto.phone,
              shippingAddress: dto.shippingAddress,
              status: OrderStatus.PENDING,
              items: {
                create: orderItemsData,
              },
            },
            include: {
              items: {
                include: {
                  productVariant: {
                    include: {
                      product: { select: { name: true, shopId: true } },
                      color: true,
                      size: true,
                    },
                  },
                },
              },
            },
          });
          createdOrders.push(order);
        }
        // Xóa giỏ hàng khi đặt hàng thành công
        await tx.cartItem.deleteMany({
          where: { cartId: cart.id },
        });
        return {
          message: 'Đặt hàng thành công',
          data: {
            totalOrdersCreated: createdOrders.length,
            orders: createdOrders,
          },
        };
      });
    } catch (dbError) {
      // Đơn không được tạo → trả lại số đã giữ trên Redis.
      await this.releaseReservedItems(reservedItems);
      if (variantRejectedByDb !== null) {
        // Redis cho qua nhưng DB báo không đủ hàng → bộ đếm Redis đang cao hơn
        // thực tế. Xóa đi để request sau nạp lại số đúng từ DB.
        await this.stockGate.invalidate(variantRejectedByDb);
      }
      throw dbError;
    }
  }

  /** Trả lại số đã giữ trên Redis. StockGateService.release không ném lỗi. */
  private async releaseReservedItems(
    items: { variantId: string; quantity: number }[],
  ): Promise<void> {
    for (const item of items) {
      await this.stockGate.release(item.variantId, item.quantity);
    }
  }

  // Láy danh sách đơn hàng
  async getOrders(userId: string, roles: string[]) {
    const isAdminOrManager = roles.some(
      (role) => role === 'ADMIN' || role === 'MANAGER',
    );
    const whereCondition = isAdminOrManager ? {} : { userId };

    return this.prisma.order.findMany({
      where: whereCondition,
      include: {
        items: {
          include: {
            productVariant: {
              include: {
                product: { select: { name: true } },
                color: true,
                size: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getShopOrders(
    userId: string,
    query: { page?: number; limit?: number; status?: string },
  ) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    // 1. Kiểm tra xem user này có shop không và shop đã active chưa
    const shop = await this.prisma.shop.findUnique({
      where: { userId },
    });

    if (!shop || shop.status !== 'ACTIVE') {
      throw new ForbiddenException(
        'Bạn cần sở hữu một cửa hàng đã kích hoạt để xem đơn hàng',
      );
    }

    // 2. Chỉ lọc những OrderItem chứa sản phẩm thuộc về shopId của người bán này
    const where: any = {
      productVariant: {
        product: {
          shopId: shop.id,
        },
      },
    };

    if (query.status) {
      where.order = { status: query.status };
    }

    try {
      const [orderItems, total] = await Promise.all([
        this.prisma.orderItem.findMany({
          where,
          skip,
          take: limit,
          include: {
            order: {
              include: {
                user: {
                  select: {
                    id: true,
                    email: true,
                    fullName: true,
                    phone: true,
                  },
                },
              },
            },
            productVariant: {
              include: {
                product: { select: { id: true, name: true, shopId: true } },
                color: true,
                size: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.orderItem.count({ where }),
      ]);

      return {
        message: 'Lấy danh sách đơn hàng của cửa hàng thành công',
        data: orderItems,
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

  async getOrderById(orderId: string, userId: string, roles: string[]) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            productVariant: {
              include: {
                product: { select: { name: true } },
                color: true,
                size: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }
    const isAdminOrManager = roles.some(
      (role) => role === 'ADMIN' || role === 'MANAGER',
    );
    if (!isAdminOrManager && order.userId !== userId) {
      throw new BadRequestException('Bạn không có quyền xem đơn hàng này');
    }

    return order;
  }

  async updateStatus(orderId: string, dto: UpdateOrderDto) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    return this.prisma.order.update({
      where: { id: orderId },
      data: { status: dto.status },
    });
  }

  private async withOrderLock<T>(
    userId: string,
    work: (tx: TxClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashText(${userId}))`;
            return work(tx);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        lastError = error;
        if (isRetryablePrismaError(error) && attempt < maxAttempts) {
          continue;
        }
        handlePrismaError(error);
      }
    }
    throw lastError;
  }
}
