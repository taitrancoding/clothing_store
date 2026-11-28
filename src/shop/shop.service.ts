import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import slugify from 'slugify';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { ShopStatus } from '../../generated/prisma';

@Injectable()
export class ShopService {
  constructor(private readonly prisma: PrismaService) {}

  // 1. Đăng ký mở cửa hàng mới
  async createShop(userId: string, dto: CreateShopDto) {
    try {
      // Kiểm tra xem user này đã sở hữu shop nào chưa (1 user chỉ mở được 1 shop)
      const existingShop = await this.prisma.shop.findUnique({
        where: { userId },
      });
      if (existingShop) {
        throw new ConflictException(
          'Mỗi tài khoản chỉ được sở hữu một cửa hàng',
        );
      }

      // Xử lý slug tự động và chống trùng lặp
      const baseSlug = slugify(dto.name, {
        lower: true,
        strict: true,
        locale: 'vi',
      });
      let slug = baseSlug;
      let counter = 1;

      while (await this.prisma.shop.findUnique({ where: { slug } })) {
        slug = `${baseSlug}-${counter}`;
        counter++;
      }

      // Dùng transaction để tạo shop và đồng thời nâng cấp role SELLER cho user
      const result = await this.prisma.$transaction(async (tx) => {
        // Tạo cửa hàng
        const shop = await tx.shop.create({
          data: {
            userId,
            name: dto.name,
            slug,
            description: dto.description,
            logo: dto.logo,
            status: ShopStatus.PENDING,
          },
        });

        // Tự động bổ sung quyền SELLER vào mảng roles của User nếu chưa có
        const user = await tx.user.findUnique({ where: { id: userId } });
        const currentRoles = user?.roles || [];
        if (!currentRoles.includes('SELLER' as any)) {
          await tx.user.update({
            where: { id: userId },
            data: { roles: [...currentRoles, 'SELLER' as any] },
          });
        }

        return shop;
      });

      return {
        message: 'Đăng ký cửa hàng thành công',
        data: result,
      };
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      handlePrismaError(error);
    }
  }

  // 2. Lấy thông tin cửa hàng của user đang đăng nhập
  async findByUserId(userId: string) {
    try {
      const shop = await this.prisma.shop.findUnique({
        where: { userId },
        include: {
          products: {
            orderBy: { createdAt: 'desc' },
          },
        },
      });

      if (!shop) {
        throw new NotFoundException('Bạn chưa đăng ký cửa hàng nào');
      }

      return {
        message: 'Lấy thông tin cửa hàng thành công',
        data: shop,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  // 3. Cập nhật thông tin cửa hàng
  async updateShop(userId: string, dto: UpdateShopDto) {
    const shop = await this.prisma.shop.findUnique({ where: { userId } });
    if (!shop) {
      throw new NotFoundException('Không tìm thấy cửa hàng của bạn');
    }

    try {
      let newSlug = undefined;
      if (dto.name) {
        const baseSlug = slugify(dto.name, {
          lower: true,
          strict: true,
          locale: 'vi',
        });
        let slug = baseSlug;
        let check = await this.prisma.shop.findFirst({
          where: { slug, NOT: { id: shop.id } },
        });

        let counter = 1;
        while (check) {
          slug = `${baseSlug}-${counter}`;
          check = await this.prisma.shop.findFirst({
            where: { slug, NOT: { id: shop.id } },
          });
          counter++;
        }
        newSlug = slug;
      }

      const updated = await this.prisma.shop.update({
        where: { id: shop.id },
        data: {
          name: dto.name,
          slug: newSlug,
          description: dto.description,
          logo: dto.logo,
        },
      });

      return {
        message: 'Cập nhật thông tin cửa hàng thành công',
        data: updated,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  async adminUpdateShopStatus(shopId: string, status: ShopStatus) {
    return this.prisma.$transaction(async (tx) => {
      const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
      if (!shop) {
        throw new NotFoundException('Không tìm thấy cửa hàng');
      }

      const updated = await tx.shop.update({
        where: { id: shopId },
        data: { status },
      });

      if (status === ShopStatus.ACTIVE) {
        const user = await tx.user.findUnique({ where: { id: shop.userId } });
        const currentRoles = user?.roles || [];
        if (!currentRoles.includes('SELLER' as any)) {
          await tx.user.update({
            where: { id: shop.userId },
            data: { roles: [...currentRoles, 'SELLER' as any] },
          });
        }
      }

      return {
        message: `Đã cập nhật trạng thái cửa hàng thành ${status}`,
        data: updated,
      };
    });
  }
}
