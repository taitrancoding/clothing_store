import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  Prisma,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  CancellationReason,
  CancellationStatus,
  ProductStatus,
  ShopStatus,
  VariantStatus,
} from '../../generated/prisma';
import { InventoryService } from '../inventory/inventory.service';
import { PRODUCT_THUMBNAIL } from '../products/product-thumbnail';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';
import { CANCELLATION_REASON_LABELS } from './cancellation-reason';
import {
  cartEmptyError,
  cartItemsChangedError,
  cartItemUnavailableError,
  outOfStockError,
} from './checkout-errors';
import { CancelOrderDto } from './dto/cancel.order.dto';
import { ReviewCancellationDto } from './dto/review-cancellation.dto';
import {
  readOrderMoney,
  settleCancelledOrder,
} from '../payment/ledger/money-ledger';

type TxClient = Prisma.TransactionClient;

const TRANSFER_NOT_CONFIRMED =
  'Đơn thanh toán chuyển khoản/QR chưa được xác nhận thanh toán thành công';

/** Phần Payment trả ra API đơn hàng; không gồm snapshot tài khoản, mã, phí hay payout. */
const ORDER_PAYMENT_SELECT = {
  method: true,
  status: true,
  settledVia: true,
} satisfies Prisma.PaymentSelect;

const REFUND_WINDOW_MS = 48 * 60 * 60 * 1000;
const MAX_INT4 = 2_147_483_647n;

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.PROCESSING, OrderStatus.CANCELLED],
  [OrderStatus.PROCESSING]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

/**
 * Các cột checkout cần của một dòng giỏ. Dùng chung cho lần đọc trước (ngoài transaction)
 * và lần đọc lại sau khi lấy khóa, để so được hai lần với nhau.
 */
const CHECKOUT_LINE_SELECT = {
  id: true,
  quantity: true,
  productVariantId: true,
  productVariant: {
    select: {
      id: true,
      price: true,
      status: true,
      inventory: { select: { stock: true } },
      product: {
        select: {
          id: true,
          name: true,
          status: true,
          shopId: true,
          shop: { select: { id: true, status: true } },
        },
      },
    },
  },
} satisfies Prisma.CartItemSelect;

type CheckoutLine = Prisma.CartItemGetPayload<{
  select: typeof CHECKOUT_LINE_SELECT;
}>;

/**
 * Thứ tự khóa dòng inventory dùng chung: productVariantId tăng dần.
 * Checkout trừ kho theo thứ tự này; hủy đơn (restoreOrderInventory) và duyệt
 * hủy (approveCancellation) hoàn kho cũng theo thứ tự này. Mọi transaction ghi nhiều dòng
 * inventory khóa các dòng theo cùng một thứ tự nên không tạo vòng chờ (deadlock 40P01).
 * So sánh chuỗi thường (không localeCompare) để không phụ thuộc locale của máy chủ.
 */
function compareByVariantId(
  a: { productVariantId: string },
  b: { productVariantId: string },
): number {
  if (a.productVariantId === b.productVariantId) return 0;
  return a.productVariantId < b.productVariantId ? -1 : 1;
}

/** Quyết định Q4: biến thể, sản phẩm và shop đều phải ACTIVE mới được đặt. */
function isLineAvailable(line: CheckoutLine): boolean {
  const variant = line.productVariant;
  return (
    variant.status === VariantStatus.ACTIVE &&
    variant.product.status === ProductStatus.ACTIVE &&
    variant.product.shop.status === ShopStatus.ACTIVE
  );
}

@Injectable()
export class OrderService {
  constructor(
    private prisma: PrismaService,
    private inventory: InventoryService,
  ) {}

  /**
   * Đặt hàng từ giỏ của người gọi, tách một đơn cho mỗi shop. Tất cả hoặc không.
   * - Có dto.cartItemIds: chỉ đặt các dòng đó, mỗi dòng đặt toàn bộ số lượng đang có trong giỏ.
   * - Không gửi: đặt toàn bộ giỏ như trước. Danh sách dòng được chốt ở lần đọc đầu; dòng thêm
   *   vào giỏ sau lúc đó không bị đặt, cũng không bị xóa.
   *
   * Thứ tự: đọc trước → transaction (khóa → đọc lại và so → kiểm tra ACTIVE → trừ kho → tạo đơn
   * → xóa đúng các dòng đã đặt). Hết hàng chỉ do câu UPDATE có điều kiện trong transaction quyết
   * định; trước transaction không có lớp giữ chỗ hay cổng chặn nào.
   */
  async createOrder(userId: string, dto: CreateOrderDto) {
    // Bước 1 — đọc trước (ngoài transaction, chưa khóa): chốt danh sách dòng sẽ đặt và báo lỗi
    // giỏ sớm. Không kết luận hết hàng ở đây; transaction sẽ đọc lại và so với bản này.
    const { cartId, lines } = await this.readCheckoutLines(
      userId,
      dto.cartItemIds,
    );
    const lineIds = lines.map((line) => line.id);

    // Bước 2 — transaction DB: chốt chặn duy nhất về tồn kho.
    return this.withOrderLock(userId, async (tx) => {
      // Mỗi lần thử chạy lại từ đầu với dữ liệu đọc mới, không dùng kết quả lần trước.
      const current = await this.rereadCheckoutLines(tx, cartId, lines);

      for (const line of current) {
        const variantId = line.productVariantId;
        const variantName = line.productVariant.product.name;

        // UPDATE … WHERE stock >= số lượng: kiểm tra đủ hàng và trừ trong cùng một câu.
        // Chưa có bản ghi inventory thì coi như hết hàng.
        const deducted =
          line.productVariant.inventory !== null &&
          (await this.inventory.deductStock(tx, variantId, line.quantity));
        if (!deducted) {
          throw outOfStockError(`Sản phẩm "${variantName}" hiện đã hết hàng`, [
            line.id,
          ]);
        }
      }

      const linesByShop = new Map<string, CheckoutLine[]>();
      for (const line of current) {
        const shopId = line.productVariant.product.shopId;
        const shopLines = linesByShop.get(shopId) ?? [];
        shopLines.push(line);
        linesByShop.set(shopId, shopLines);
      }

      const createdOrders = [];

      for (const shopLines of linesByShop.values()) {
        let shopTotalPrice = 0;
        const orderItemsData = [];

        // Giá và số lượng là dữ liệu vừa đọc trong transaction, không lấy từ client.
        for (const line of shopLines) {
          const variant = line.productVariant;
          const itemTotal = variant.price * line.quantity;
          shopTotalPrice += itemTotal;

          orderItemsData.push({
            productVariantId: variant.id,
            quantity: line.quantity,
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

      // Chỉ xóa đúng các dòng vừa đặt, không bao giờ xóa theo cả giỏ.
      // Số dòng xóa được phải bằng số dòng đã đặt. Thiếu nghĩa là có dòng vừa biến mất ngoài
      // khóa của người mua (vd. seller xóa biến thể, CartItem bị xóa dây chuyền) → rollback.
      const deleted = await tx.cartItem.deleteMany({
        where: { cartId, id: { in: lineIds } },
      });
      if (deleted.count !== lineIds.length) {
        throw cartItemsChangedError(lineIds);
      }

      return {
        message: 'Đặt hàng thành công',
        data: {
          totalOrdersCreated: createdOrders.length,
          orders: createdOrders,
          checkedOutCartItemIds: lineIds,
        },
      };
    });
  }

  /**
   * Bước 1 của checkout: đọc trước các dòng sẽ đặt, chỉ trong giỏ của người gọi.
   * - Không gửi cartItemIds: mọi dòng hiện có (hành vi cũ). Giỏ trống → 400 CART_EMPTY.
   * - Có cartItemIds: chỉ các dòng đó. Mã không có trong giỏ của người gọi (đã xóa, đã đặt ở tab
   *   khác, hay thuộc giỏ người khác) → 409 CART_ITEMS_CHANGED, cùng một phản hồi cho mọi
   *   trường hợp; danh sách mã trong lỗi chỉ gồm mã chính người gọi đã gửi.
   * - Dòng có biến thể/sản phẩm/shop không ACTIVE → 409 CART_ITEM_UNAVAILABLE.
   * Trả về các dòng đã sắp theo productVariantId.
   */
  private async readCheckoutLines(
    userId: string,
    cartItemIds: string[] | undefined,
  ): Promise<{ cartId: string; lines: CheckoutLine[] }> {
    // DTO đã chặn mã trùng; bỏ trùng ở đây để service vẫn đúng nếu được gọi không qua DTO.
    const requestedIds =
      cartItemIds === undefined ? undefined : [...new Set(cartItemIds)];

    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      select: {
        id: true,
        items: {
          where: requestedIds ? { id: { in: requestedIds } } : undefined,
          select: CHECKOUT_LINE_SELECT,
        },
      },
    });
    const found = cart?.items ?? [];

    if (requestedIds) {
      const foundIds = new Set(found.map((line) => line.id));
      const missing = requestedIds.filter((id) => !foundIds.has(id));
      if (missing.length > 0) {
        throw cartItemsChangedError(missing);
      }
    }
    if (!cart || found.length === 0) {
      throw cartEmptyError();
    }

    const lines = [...found].sort(compareByVariantId);
    this.assertLinesAvailable(lines);
    return { cartId: cart.id, lines };
  }

  /**
   * Trong transaction, ngay sau khóa advisory: đọc lại đúng các dòng của lần đọc trước, trong giỏ
   * của người gọi. Read Committed nên câu này thấy mọi thay đổi đã commit trước nó, kể cả thao tác
   * giỏ vừa nhả cùng khóa.
   * So với lần đọc trước (lần chốt danh sách dòng sẽ đặt): dòng mất, đổi biến thể hoặc đổi số
   * lượng → 409 CART_ITEMS_CHANGED. Sau đó kiểm tra lại ACTIVE.
   * Trả về dữ liệu vừa đọc (giá, trạng thái mới nhất), giữ thứ tự của lần đọc trước.
   */
  private async rereadCheckoutLines(
    tx: TxClient,
    cartId: string,
    snapshot: CheckoutLine[],
  ): Promise<CheckoutLine[]> {
    const rows = await tx.cartItem.findMany({
      where: { cartId, id: { in: snapshot.map((line) => line.id) } },
      select: CHECKOUT_LINE_SELECT,
    });
    const rowsById = new Map(rows.map((row) => [row.id, row]));

    const current: CheckoutLine[] = [];
    const changed: string[] = [];
    for (const before of snapshot) {
      const now = rowsById.get(before.id);
      if (
        now &&
        now.productVariantId === before.productVariantId &&
        now.quantity === before.quantity
      ) {
        current.push(now);
      } else {
        changed.push(before.id);
      }
    }
    if (changed.length > 0) {
      throw cartItemsChangedError(changed);
    }

    this.assertLinesAvailable(current);
    return current;
  }

  /** Q4: dòng nào có biến thể, sản phẩm hoặc shop không ACTIVE → 409 CART_ITEM_UNAVAILABLE. */
  private assertLinesAvailable(lines: CheckoutLine[]): void {
    const unavailable = lines.filter((line) => !isLineAvailable(line));
    if (unavailable.length > 0) {
      throw cartItemUnavailableError(
        unavailable.map((line) => ({
          id: line.id,
          productName: line.productVariant.product.name,
        })),
      );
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
        payment: { select: ORDER_PAYMENT_SELECT },
        items: {
          include: {
            productVariant: {
              include: {
                product: { select: { name: true, images: PRODUCT_THUMBNAIL } },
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
                    fullName: true,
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
        payment: { select: ORDER_PAYMENT_SELECT },
        // Đánh giá đã viết cho đơn này, để giao diện biết sản phẩm nào còn chờ đánh giá.
        reviews: { select: { id: true, productId: true, rating: true } },
        items: {
          include: {
            productVariant: {
              include: {
                product: { select: { name: true, images: PRODUCT_THUMBNAIL } },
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

    const refundPreview = await this.calculateRefund(this.prisma, order);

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

        const refund = await this.calculateRefund(tx, order);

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
            status: CancellationStatus.APPROVED,
            refundAmount: refund.refundAmount,
            refundEtaAt: refund.refundEtaAt,
            refundWindowText: refund.refundWindowText,
          },
        });

        await this.restoreOrderInventory(tx, order.items);
        await settleCancelledOrder(tx, order.id, userId);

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

    const cancelNote = dto.note?.trim();
    if (dto.status === OrderStatus.CANCELLED && (!actor || !cancelNote)) {
      throw new BadRequestException('Vui lòng nhập lý do hủy đơn');
    }

    // Lần đọc trên (ngoài transaction) CHỈ dùng để trả 404/403 sớm. Mọi quyết định chuyển trạng
    // thái dưới đây dựa trên lần đọc lại SAU khi khóa dòng orders (PAYOUT-CANCEL-RACE, D1):
    // giữa lần đọc trên và lúc có khóa, đơn có thể đã được giao, đã vào đợt chi trả hoặc đã hủy.
    return this.prisma.$transaction(async (tx) => {
      // 1. Khóa dòng orders: cùng khóa và cùng thứ tự (orders trước inventories / Payment) với
      //    cancelOrder, approveCancellation, confirmPayment và createShopPayout.
      const locked = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
      );
      if (locked.length === 0) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }

      // 2. Đọc lại đơn và thanh toán dưới khóa (Read Committed: thấy mọi thay đổi đã commit).
      const current = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true, payment: true },
      });
      if (!current) {
        throw new NotFoundException('Không tìm thấy đơn hàng');
      }

      // 3. Kiểm tra chuyển trạng thái theo trạng thái VỪA ĐỌC.
      const allowedNext = ALLOWED_ORDER_TRANSITIONS[current.status] ?? [];
      if (!allowedNext.includes(dto.status)) {
        throw new BadRequestException(
          `Không thể chuyển trạng thái đơn từ ${current.status} sang ${dto.status}`,
        );
      }

      this.assertPaymentAllowsProcessing(dto.status, current.payment);
      this.assertPaymentAllowsShipping(dto.status, current.payment);

      // 4. Không hủy đơn mà khoản thanh toán đã nằm trong đợt chi trả cho shop.
      if (dto.status === OrderStatus.CANCELLED && current.payment?.payoutId) {
        throw new BadRequestException(
          'Khoản thanh toán của đơn này đã nằm trong đợt chi trả cho shop',
        );
      }

      // 5. Cập nhật có điều kiện theo trạng thái vừa đọc: không ghi đè một trạng thái mới hơn.
      //    Đang giữ khóa nên count luôn là 1; nếu khác, rollback toàn bộ.
      const changed = await tx.order.updateMany({
        where: { id: orderId, status: current.status },
        data: { status: dto.status },
      });
      if (changed.count !== 1) {
        throw new ConflictException(
          'Trạng thái đơn hàng vừa thay đổi, vui lòng tải lại và thử lại',
        );
      }

      // 6. Hủy đơn: hoàn kho trong CÙNG transaction (lỗi hoàn kho → rollback cả trạng thái).
      if (dto.status === OrderStatus.CANCELLED && actor && cancelNote) {
        const refund = await this.calculateRefund(tx, current);
        const cancellation = {
          status: CancellationStatus.APPROVED,
          adminNote: cancelNote,
          refundAmount: refund.refundAmount,
          refundEtaAt: refund.refundEtaAt,
          refundWindowText: refund.refundWindowText,
        };
        await tx.orderCancellation.upsert({
          where: { orderId },
          create: {
            ...cancellation,
            orderId,
            userId: actor.id,
            reasonCode: CancellationReason.OTHER,
            reasonDetail: cancelNote,
          },
          update: cancellation,
        });
        await this.restoreOrderInventory(tx, current.items);
        await settleCancelledOrder(tx, orderId, actor.id);
      }

      return tx.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  /** Chuyển khoản phải nhận được tiền trước khi shop chuẩn bị hàng; COD thu tiền khi giao. */
  private assertPaymentAllowsProcessing(
    targetStatus: OrderStatus,
    payment: { method: PaymentMethod; status: PaymentStatus } | null,
  ): void {
    if (
      targetStatus === OrderStatus.PROCESSING &&
      payment?.method === PaymentMethod.BANK_TRANSFER &&
      payment.status !== PaymentStatus.SUCCESS
    ) {
      throw new BadRequestException(TRANSFER_NOT_CONFIRMED);
    }
  }

  private assertPaymentAllowsShipping(
    targetStatus: OrderStatus,
    payment: { method: PaymentMethod; status: PaymentStatus } | null,
  ): void {
    if (
      targetStatus !== OrderStatus.SHIPPED &&
      targetStatus !== OrderStatus.DELIVERED
    ) {
      return;
    }

    if (!payment) {
      throw new BadRequestException(
        'Đơn hàng chưa có thông tin thanh toán, không thể giao hàng',
      );
    }

    if (payment.method === PaymentMethod.COD) {
      // COD thu tiền khi giao, nên được giao khi thanh toán còn PENDING.
      if (
        payment.status !== PaymentStatus.PENDING &&
        payment.status !== PaymentStatus.SUCCESS
      ) {
        throw new BadRequestException(
          `Thanh toán COD của đơn đang ở trạng thái ${payment.status}, không thể giao hàng`,
        );
      }
      return;
    }

    if (payment.status !== PaymentStatus.SUCCESS) {
      throw new BadRequestException(TRANSFER_NOT_CONFIRMED);
    }
  }

  /** Số tiền sẽ hoàn khi hủy đơn: đúng số khách đã trả theo sổ, không phải tổng tiền của đơn. */
  private async calculateRefund(
    client: Pick<TxClient, '$queryRaw'>,
    order: {
      id: string;
      payment: {
        method: PaymentMethod;
        status: PaymentStatus;
        amount: number;
      } | null;
    },
  ) {
    const money = await readOrderMoney(client, order.id);
    const { payment } = order;
    // Đơn xác nhận trước khi có sổ tiền: chưa có giao dịch nên lấy số đã được xác nhận.
    const confirmedBeforeLedger =
      money.proven === 0n &&
      payment?.status === PaymentStatus.SUCCESS &&
      payment.method !== PaymentMethod.COD;
    const amount = confirmedBeforeLedger
      ? BigInt(payment.amount)
      : money.inUse + money.owed - money.refunded;

    if (amount === 0n) {
      return {
        refundRequired: false,
        refundAmount: 0,
        refundEtaAt: null,
        refundWindowText: 'Không phát sinh hoàn tiền',
      };
    }
    if (amount > MAX_INT4) {
      throw new ConflictException(
        'Số tiền cần hoàn quá lớn để hủy trực tiếp, vui lòng liên hệ hỗ trợ',
      );
    }
    return {
      refundRequired: true,
      refundAmount: Number(amount),
      refundEtaAt: new Date(Date.now() + REFUND_WINDOW_MS),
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
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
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
  ): Promise<void> {
    // Hoàn kho theo thứ tự khóa chung (compareByVariantId), không theo thứ tự dòng hàng do DB
    // trả về. Sắp xếp trên bản sao để không đổi mảng của bên gọi.
    const itemsInLockOrder = [...items].sort(compareByVariantId);
    for (const item of itemsInLockOrder) {
      await this.inventory.restoreStock(
        tx,
        item.productVariantId,
        item.quantity,
      );
    }
  }

  async approveCancellation(
    cancellationId: string,
    dto: ReviewCancellationDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Tìm đơn của yêu cầu (chưa khóa) chỉ để biết khóa dòng orders nào; order_id của một yêu
      //    cầu hủy không đổi.
      const target = await tx.orderCancellation.findUnique({
        where: { id: cancellationId },
        select: { orderId: true },
      });
      if (!target) {
        throw new NotFoundException('Không tìm thấy yêu cầu hủy đơn');
      }

      // 2. Khóa dòng orders: cùng khóa và cùng thứ tự (orders trước inventories) với cancelOrder,
      //    updateStatus → CANCELLED và xác nhận thanh toán. Mọi thao tác đổi trạng thái của đơn này
      //    chạy lần lượt.
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${target.orderId} FOR UPDATE`;

      // 3. Đọc lại SAU khi có khóa (Read Committed: thấy mọi thay đổi đã commit trước đó).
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

      // 4. Giành quyền xử lý có điều kiện, TRƯỚC khi hoàn kho: chỉ đúng một transaction đổi được
      //    PENDING_REVIEW → APPROVED. Đây là chốt thứ hai bên cạnh khóa dòng orders.
      const claimed = await tx.orderCancellation.updateMany({
        where: {
          id: cancellationId,
          status: CancellationStatus.PENDING_REVIEW,
        },
        data: { status: CancellationStatus.APPROVED },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Yêu cầu hủy đơn này đã được xử lý');
      }

      const refund = await this.calculateRefund(tx, cancellation.order);

      // 5. Hoàn trả tồn kho cho từng biến thể, theo thứ tự khóa chung (compareByVariantId)
      // để không tạo vòng chờ với checkout đang trừ kho cùng các biến thể. Dùng chung
      // restoreStock với hủy đơn (cộng đủ số lượng; chỉ chặn tràn int4 → 409, rollback toàn bộ).
      await this.restoreOrderInventory(tx, cancellation.order.items);

      // 6. Cập nhật trạng thái đơn hàng -> CANCELLED
      await tx.order.update({
        where: { id: cancellation.orderId },
        data: { status: OrderStatus.CANCELLED },
      });

      // 7. Ghi nghĩa vụ hoàn và đưa Payment về REFUND_PENDING hoặc CLOSED theo sổ tiền
      await settleCancelledOrder(tx, cancellation.orderId, actorId);

      // 8. Cập nhật thông tin duyệt trên OrderCancellation (trạng thái đã là APPROVED từ bước 4)
      const updatedCancellation = await tx.orderCancellation.update({
        where: { id: cancellationId },
        data: {
          status: CancellationStatus.APPROVED,
          refundAmount: refund.refundAmount,
          refundEtaAt: refund.refundEtaAt,
          refundWindowText:
            dto.refundWindowText?.trim() || refund.refundWindowText,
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
