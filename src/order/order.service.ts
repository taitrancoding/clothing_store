import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderStatus } from '../../generated/prisma';
import { Prisma } from '../../generated/prisma';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class OrderService {
  constructor(private prisma: PrismaService) {}

  // Tạo đơn hàng từ giỏ hiện tại
  async createOrder(userId: string, dto: CreateOrderDto) {
    return this.withOrderLock(userId, async (tx) => {
      // kiểm tra giỏ hàng
      const cart = await tx.cart.findUnique({
        where: { userId },
        include: {
          items: {
            include: {
              productVariant: true,
            },
          },
        },
      });

      if (!cart || cart.items.length == 0) {
        throw new BadRequestException(
          'Giỏ hàng của bạn đang trống, không thể đặt hàng',
        );
      }
      // Tính tổng đơn hàng
      const totalPrice = cart.items.reduce(
        (sum, item) => sum + item.productVariant.price * item.quantity,
        0,
      );

      const order = await tx.order.create({
        data: {
          userId,
          totalPrice,
          receiverName: dto.receiverName,
          phone: dto.phone,
          shippingAddress: dto.shippingAddress,
          status: OrderStatus.PENDING,
          items: {
            create: cart.items.map((item) => ({
              productVariantId: item.productVariantId,
              quantity: item.quantity,
              price: item.productVariant.price,
            })),
          },
        },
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
      // Xóa giỏ hàng khi đặt hàng thành công
      await tx.cartItem.deleteMany({
        where: { cartId: cart.id },
      });
      return order;
    });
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
