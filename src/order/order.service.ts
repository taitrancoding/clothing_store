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
import {
  Prisma,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  CancellationStatus,
} from '../../generated/prisma';
import { InventoryService } from '../inventory/inventory.service';
import { StockGateService } from '../inventory/stock-gate.service';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';
import { CANCELLATION_REASON_LABELS } from './cancellation-reason';
import { CancelOrderDto } from './dto/cancel.order.dto';
import { ReviewCancellationDto } from './dto/review-cancellation.dto';

type TxClient = Prisma.TransactionClient;

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.PROCESSING, OrderStatus.CANCELLED],
  [OrderStatus.PROCESSING]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};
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
    query: { page?: number; limit?: number; status?: OrderStatus },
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

    // 2. Chỉ lọc những OrderItem chứa sản phẩm thuộc về shopId của người bán này.
    // shop.id lấy từ actor đã xác thực, không bao giờ lấy shopId từ client.
    const where: Prisma.OrderItemWhereInput = {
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
            // Chọn rõ từng field của Order (allowlist), KHÔNG lấy totalPrice: một Order cũ
            // có thể chứa hàng của nhiều shop (schema không ràng buộc Order thuộc một shop),
            // khi đó totalPrice là tổng tiền cả đơn và làm lộ số tiền ở shop khác.
            // Không lấy order.items: chỉ trả các dòng hàng của shop này (where ở trên).
            order: {
              select: {
                id: true,
                userId: true,
                status: true,
                receiverName: true,
                phone: true,
                shippingAddress: true,
                createdAt: true,
                updatedAt: true,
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

  // Lấy đầy đủ dữ liệu đơn hàng + sản phẩm + danh sách lý do + dự kiến hoàn tiền cho form hủy đơn
  async getCancelPreview(orderId: string, userId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            productVariant: {
              include: {
                product: { select: { id: true, name: true, slug: true } },
                color: { select: { code: true, name: true, hexCode: true } },
                size: { select: { code: true, name: true } },
              },
            },
          },
        },
        payment: true,
        cancellation: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }
    if (order.userId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền thao tác trên đơn hàng này',
      );
    }

    const canCancel =
      (order.status === OrderStatus.PENDING ||
        order.status === OrderStatus.PROCESSING) &&
      !order.cancellation;

    const refundPreview = this.calculateRefundPreview(
      new Date(),
      order.totalPrice,
      order.payment?.method,
      order.payment?.status,
    );

    return {
      canCancel,
      order: {
        id: order.id,
        status: order.status,
        totalPrice: order.totalPrice,
        receiverName: order.receiverName,
        phone: order.phone,
        shippingAddress: order.shippingAddress,
        createdAt: order.createdAt,
      },
      items: order.items.map((item) => ({
        orderItemId: item.id,
        productId: item.productVariant.product.id,
        productName: item.productVariant.product.name,
        variantId: item.productVariantId,
        sku: item.productVariant.sku,
        color: item.productVariant.color.name,
        size: item.productVariant.size.name,
        quantity: item.quantity,
        price: item.price,
        subtotal: item.price * item.quantity,
      })),
      payment: order.payment
        ? {
            method: order.payment.method,
            status: order.payment.status,
            amount: order.payment.amount,
          }
        : null,
      cancellation: order.cancellation,
      refundPreview,
      reasons: Object.entries(CANCELLATION_REASON_LABELS).map(
        ([code, label]) => ({
          code,
          label,
        }),
      ),
    };
  }

  // Người dùng gửi form hủy đơn (kèm lý do, ảnh/video minh chứng) -> hoàn kho + hẹn hoàn tiền
  async cancelOrder(orderId: string, userId: string, dto: CancelOrderDto) {
    const variantIdsToInvalidate: string[] = [];

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // Khóa dòng order để chống 2 request hủy trùng gây hoàn kho 2 lần
        const locked = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new NotFoundException('Không tìm thấy đơn hàng');
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            items: true,
            payment: true,
            cancellation: true,
          },
        });

        if (!order) {
          throw new NotFoundException('Không tìm thấy đơn hàng');
        }
        if (order.userId !== userId) {
          throw new ForbiddenException('Bạn không có quyền hủy đơn hàng này');
        }
        if (order.status === OrderStatus.CANCELLED || order.cancellation) {
          throw new BadRequestException('Đơn hàng đã được hủy trước đó');
        }
        if (
          order.status === OrderStatus.SHIPPED ||
          order.status === OrderStatus.DELIVERED
        ) {
          throw new BadRequestException(
            'Đơn hàng đang giao hoặc đã giao, không thể hủy trực tiếp',
          );
        }

        const now = new Date();
        const refund = this.calculateRefundPreview(
          now,
          order.totalPrice,
          order.payment?.method,
          order.payment?.status,
        );

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.CANCELLED },
        });

        const cancellation = await tx.orderCancellation.create({
          data: {
            orderId: order.id,
            userId,
            reasonCode: dto.reasonCode,
            reasonDetail: dto.reasonDetail?.trim() || null,
            evidenceUrls: dto.evidenceUrls ?? [],
            refundAmount: refund.refundAmount,
            refundEtaAt: refund.refundEtaAt,
            refundWindowText: refund.refundWindowText,
          },
        });

        const restoredVariants = await this.restoreOrderInventory(
          tx,
          order.items,
        );
        variantIdsToInvalidate.push(...restoredVariants);

        return {
          message: 'Hủy đơn hàng thành công',
          data: {
            order: updatedOrder,
            cancellation: {
              ...cancellation,
              reasonLabel: CANCELLATION_REASON_LABELS[dto.reasonCode],
            },
            refund,
          },
        };
      });

      // Xóa cache Redis sau khi DB đã commit thành công
      for (const variantId of new Set(variantIdsToInvalidate)) {
        await this.stockGate.invalidate(variantId);
      }

      return result;
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      handlePrismaError(error);
    }
  }

  async updateStatus(
    orderId: string,
    dto: UpdateOrderDto,
    actor?: { id: string; roles: string[] },
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payment: true,
        items: {
          include: {
            productVariant: {
              include: {
                product: {
                  include: { shop: true },
                },
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (actor) {
      const isAdminOrManager = actor.roles.some(
        (role) => role === 'ADMIN' || role === 'MANAGER',
      );
      const isSellerOfOrder = order.items.some(
        (item) => item.productVariant.product.shop.userId === actor.id,
      );
      if (!isAdminOrManager && !isSellerOfOrder) {
        throw new ForbiddenException(
          'Bạn không có quyền cập nhật trạng thái đơn hàng này',
        );
      }
    }

    const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.status] ?? [];
    if (!allowedNext.includes(dto.status)) {
      throw new BadRequestException(
        `Không thể chuyển trạng thái đơn từ ${order.status} sang ${dto.status}`,
      );
    }

    if (
      (dto.status === OrderStatus.SHIPPED ||
        dto.status === OrderStatus.DELIVERED) &&
      order.payment &&
      order.payment.method !== PaymentMethod.COD &&
      order.payment.status !== PaymentStatus.SUCCESS
    ) {
      throw new BadRequestException(
        'Đơn thanh toán chuyển khoản/QR chưa được xác nhận thanh toán thành công',
      );
    }

    if (dto.status !== OrderStatus.CANCELLED) {
      return this.prisma.order.update({
        where: { id: orderId },
        data: { status: dto.status },
      });
    }

    // Nếu chuyển sang CANCELLED -> khóa dòng order, hoàn kho và invalidate Redis
    const variantIdsToInvalidate: string[] = [];

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
      );
      if (locked.length === 0) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }

      const existing = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!existing) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }
      if (existing.status === OrderStatus.CANCELLED) {
        return existing;
      }

      const updated = await tx.order.update({
        where: { id: orderId },
        data: { status: OrderStatus.CANCELLED },
      });

      const restoredVariants = await this.restoreOrderInventory(
        tx,
        existing.items,
      );
      variantIdsToInvalidate.push(...restoredVariants);

      return updated;
    });

    for (const variantId of new Set(variantIdsToInvalidate)) {
      await this.stockGate.invalidate(variantId);
    }

    return updatedOrder;
  }

  private calculateRefundPreview(
    now: Date,
    totalPrice: number,
    paymentMethod?: PaymentMethod,
    paymentStatus?: PaymentStatus,
  ) {
    const isPaidOnline =
      paymentStatus === PaymentStatus.SUCCESS &&
      paymentMethod !== undefined &&
      paymentMethod !== PaymentMethod.COD;

    if (!isPaidOnline) {
      return {
        refundRequired: false,
        refundAmount: 0,
        refundEtaAt: null,
        refundWindowText: 'Không phát sinh hoàn tiền',
      };
    }

    const refundWindowHours = 48;
    return {
      refundRequired: true,
      refundAmount: totalPrice,
      refundEtaAt: new Date(now.getTime() + refundWindowHours * 60 * 60 * 1000),
      refundWindowText: 'Trong vòng 24 - 48 giờ làm việc',
    };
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

  private async restoreOrderInventory(
    tx: TxClient,
    items: { productVariantId: string; quantity: number }[],
  ): Promise<string[]> {
    const restoredVariantIds: string[] = [];
    for (const item of items) {
      await this.inventory.restoreStock(
        tx,
        item.productVariantId,
        item.quantity,
      );
      restoredVariantIds.push(item.productVariantId);
    }
    return restoredVariantIds;
  }

  async approveCancellation(
    cancellationId: string,
    dto: ReviewCancellationDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const cancellation = await tx.orderCancellation.findUnique({
        where: { id: cancellationId },
        include: {
          order: {
            include: {
              items: true,
              payment: true,
            },
          },
        },
      });

      if (!cancellation) {
        throw new NotFoundException('Không tìm thấy yêu cầu hủy đơn');
      }

      if (cancellation.status !== CancellationStatus.PENDING_REVIEW) {
        throw new BadRequestException('Yêu cầu hủy đơn này đã được xử lý');
      }

      if (
        cancellation.order.status === OrderStatus.SHIPPED ||
        cancellation.order.status === OrderStatus.DELIVERED ||
        cancellation.order.status === OrderStatus.CANCELLED
      ) {
        throw new BadRequestException(
          `Không thể duyệt hủy đơn ở trạng thái ${cancellation.order.status}`,
        );
      }

      if (cancellation.order.payment?.payoutId) {
        throw new BadRequestException(
          'Khoản thanh toán của đơn này đã nằm trong đợt chi trả cho shop',
        );
      }

      // 1. Hoàn trả tồn kho cho từng biến thể
      for (const item of cancellation.order.items) {
        await tx.inventory.upsert({
          where: { productVariantId: item.productVariantId },
          create: {
            productVariantId: item.productVariantId,
            stock: item.quantity,
          },
          update: {
            stock: { increment: item.quantity },
          },
        });
      }

      // 2. Cập nhật trạng thái đơn hàng -> CANCELLED
      await tx.order.update({
        where: { id: cancellation.orderId },
        data: { status: OrderStatus.CANCELLED },
      });

      // 3. Nếu đơn đã thanh toán thành công thì đánh dấu REFUNDED & refundedAt
      const shouldRefund =
        cancellation.order.payment?.status === PaymentStatus.SUCCESS;

      if (shouldRefund && cancellation.order.payment) {
        await tx.payment.update({
          where: { id: cancellation.order.payment.id },
          data: {
            status: PaymentStatus.REFUNDED,
            refundedAt: new Date(),
          },
        });
      }

      // 4. Cập nhật thông tin duyệt trên OrderCancellation
      const updatedCancellation = await tx.orderCancellation.update({
        where: { id: cancellationId },
        data: {
          status: CancellationStatus.APPROVED,
          refundAmount: shouldRefund ? cancellation.order.totalPrice : 0,
          refundWindowText:
            dto.refundWindowText?.trim() ||
            (shouldRefund ? '24-48 giờ làm việc' : null),
          adminNote: dto.adminNote?.trim() || null,
        },
      });

      return {
        message: 'Duyệt hủy đơn thành công',
        data: updatedCancellation,
      };
    });
  }
}
