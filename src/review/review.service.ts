import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, ShopStatus } from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { ReplyReviewDto } from './dto/reply-review.dto';

@Injectable()
export class ReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async createReview(userId: string, dto: CreateReviewDto) {
    const deliveredOrder = await this.prisma.order.findFirst({
      where: {
        userId,
        status: OrderStatus.DELIVERED,
        ...(dto.orderId ? { id: dto.orderId } : {}),
        items: {
          some: {
            productVariant: {
              productId: dto.productId,
            },
          },
        },
      },
      select: { id: true },
    });

    if (!deliveredOrder) {
      throw new BadRequestException(
        'Bạn chỉ có thể đánh giá sản phẩm sau khi đơn hàng đã giao thành công (DELIVERED)',
      );
    }

    try {
      const review = await this.prisma.review.create({
        data: {
          userId,
          productId: dto.productId,
          orderId: deliveredOrder.id,
          rating: dto.rating,
          comment: dto.comment?.trim() || null,
          images: dto.images ?? [],
        },
        include: {
          user: {
            select: { id: true, fullName: true, avatar: true },
          },
        },
      });

      return {
        message: 'Đánh giá sản phẩm thành công',
        data: review,
      };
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

  async updateReview(userId: string, reviewId: string, dto: UpdateReviewDto) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review) {
      throw new NotFoundException('Không tìm thấy đánh giá');
    }
    if (review.userId !== userId) {
      throw new ForbiddenException(
        'Bạn chỉ có thể sửa đánh giá của chính mình',
      );
    }

    try {
      const updated = await this.prisma.review.update({
        where: { id: reviewId },
        data: {
          rating: dto.rating,
          comment:
            dto.comment !== undefined ? dto.comment?.trim() || null : undefined,
          images: dto.images,
        },
      });

      return {
        message: 'Cập nhật đánh giá thành công',
        data: updated,
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async removeReview(userId: string, roles: string[], reviewId: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review) {
      throw new NotFoundException('Không tìm thấy đánh giá');
    }

    const isAdmin = roles.includes('ADMIN');
    if (review.userId !== userId && !isAdmin) {
      throw new ForbiddenException('Bạn không có quyền xóa đánh giá này');
    }

    try {
      await this.prisma.review.delete({ where: { id: reviewId } });
      return { message: 'Đã xóa đánh giá thành công' };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async findByProduct(
    productId: string,
    query: {
      page?: number;
      limit?: number;
      rating?: number;
      hasImages?: boolean | string;
    },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const onlyWithImages =
      query.hasImages === true || query.hasImages === 'true';

    const where: any = {
      productId,
      ...(query.rating ? { rating: Number(query.rating) } : {}),
      ...(onlyWithImages ? { images: { isEmpty: false } } : {}),
    };

    try {
      const [reviews, total, stats] = await Promise.all([
        this.prisma.review.findMany({
          where,
          skip,
          take: limit,
          include: {
            user: {
              select: { id: true, fullName: true, avatar: true },
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.review.count({ where }),
        this.prisma.review.aggregate({
          where: { productId },
          _avg: { rating: true },
          _count: { id: true },
        }),
      ]);

      return {
        data: reviews,
        summary: {
          averageRating: Number((stats._avg.rating ?? 0).toFixed(1)),
          totalReviews: stats._count.id,
        },
        meta: {
          total,
          page,
          limit,
          lastPage: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async replyReview(
    userId: string,
    roles: string[],
    reviewId: string,
    dto: ReplyReviewDto,
  ) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        product: {
          select: {
            shop: {
              select: { userId: true, status: true },
            },
          },
        },
      },
    });

    if (!review) {
      throw new NotFoundException('Không tìm thấy đánh giá');
    }

    const isAdminOrManager = roles.some(
      (r) => r === 'ADMIN' || r === 'MANAGER',
    );
    const isShopOwner = review.product.shop.userId === userId;

    if (!isAdminOrManager && !isShopOwner) {
      throw new ForbiddenException(
        'Chỉ chủ cửa hàng sở hữu sản phẩm mới có quyền phản hồi đánh giá này',
      );
    }

    if (!isAdminOrManager && review.product.shop.status !== ShopStatus.ACTIVE) {
      throw new ForbiddenException(
        'Cửa hàng của bạn cần được kích hoạt để phản hồi đánh giá',
      );
    }

    try {
      const updated = await this.prisma.review.update({
        where: { id: reviewId },
        data: {
          sellerReply: dto.sellerReply.trim(),
          repliedAt: new Date(),
        },
      });

      return {
        message: 'Phản hồi đánh giá thành công',
        data: updated,
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }
}
