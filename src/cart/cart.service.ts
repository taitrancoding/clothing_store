import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AddToCartDto } from './dto/add-to-cart.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';
import { Prisma } from '../../generated/prisma';
import { PRODUCT_THUMBNAIL } from '../products/product-thumbnail';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class CartService {
  constructor(private prisma: PrismaService) {}

  // Lấy giỏ hàng của người dùng, nếu chưa có thì tạo mới
  private async getOrCreateCart(tx: TxClient, userId: string) {
    let cart = await tx.cart.findUnique({
      where: { userId },
    });

    if (!cart) {
      cart = await tx.cart.create({
        data: { userId },
      });
    }
    return cart;
  }

  async getCart(userId: string) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: {
        items: {
          include: {
            productVariant: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    price: true,
                    slug: true,
                    images: PRODUCT_THUMBNAIL,
                    shop: {
                      select: { id: true, name: true, slug: true, logo: true },
                    },
                  },
                },
                color: { select: { id: true, name: true, hexCode: true } },
                size: { select: { id: true, name: true, code: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!cart) {
      return { items: [], totalPrice: 0 };
    }
    // Tính tổng giá trị giỏ hàng
    const totalPrice = cart.items.reduce(
      (sum, item) => sum + Number(item.productVariant.price) * item.quantity,
      0,
    );

    return { ...cart, totalPrice };
  }

  // Thêm sản phẩm vào giỏ hàng
  async addToCart(userId: string, dto: AddToCartDto) {
    return this.withCartLock(userId, async (tx) => {
      const cart = await this.getOrCreateCart(tx, userId);

      // Kiểm tra sản phẩm có tồn tại không
      const variant = await tx.productVariant.findUnique({
        where: { id: dto.productVariantId },
      });
      if (!variant) {
        throw new NotFoundException('Không tìm thấy sản phẩm');
      }

      // Kiểm tra xem sản phẩm đã có trong giỏ hàng chưa
      const existingItem = await tx.cartItem.findUnique({
        where: {
          cartId_productVariantId: {
            cartId: cart.id,
            productVariantId: dto.productVariantId,
          },
        },
      });

      if (existingItem) {
        // nếu có thì + thêm số lượng
        return tx.cartItem.update({
          where: { id: existingItem.id },
          data: { quantity: existingItem.quantity + dto.quantity },
        });
      }

      // Nếu chưa có thì tạo mới item trong giỏ
      return tx.cartItem.create({
        data: {
          cartId: cart.id,
          productVariantId: dto.productVariantId,
          quantity: dto.quantity,
        },
      });
    });
  }

  async updateItemQuantity(
    userId: string,
    itemId: string,
    dto: UpdateCartItemDto,
  ) {
    return this.withCartLock(userId, async (tx) => {
      const cart = await this.getOrCreateCart(tx, userId);

      // Kiểm tra xem sản phẩm có tồn tại trong giỏ hàng không
      const cartItem = await tx.cartItem.findFirst({
        where: { id: itemId, cartId: cart.id },
      });

      if (!cartItem) {
        throw new NotFoundException('Không tìm thấy sản phẩm trong giỏ hàng');
      }

      return tx.cartItem.update({
        where: { id: itemId },
        data: { quantity: dto.quantity },
      });
    });
  }

  // Xóa 1 sản phẩm khỏi giỏ hàng
  async removeItem(userId: string, itemId: string) {
    return this.withCartLock(userId, async (tx) => {
      const cart = await this.getOrCreateCart(tx, userId);

      const cartItem = await tx.cartItem.findFirst({
        where: { id: itemId, cartId: cart.id },
      });

      if (!cartItem) {
        throw new NotFoundException('Không tìm thấy sản phẩm trong giỏ hàng');
      }

      return tx.cartItem.delete({
        where: { id: itemId },
      });
    });
  }

  private async withCartLock<T>(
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
}
