import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import slugify from 'slugify';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { Prisma, ShopStatus, UserRole } from '../../generated/prisma';
import {
  ADMIN_SHOPS_DEFAULT_LIMIT,
  ADMIN_SHOPS_DEFAULT_PAGE,
  QueryAdminShopsDto,
} from './dto/query-admin-shops.dto';
import {
  ADMIN_SHOP_LIST_SELECT,
  ADMIN_SHOP_SORT_ORDER,
  PUBLIC_SHOP_SELECT,
  buildAdminShopWhere,
  isReservedShopSlug,
  isWellFormedShopSlug,
} from './shop-query';

const SHOP_NOT_FOUND = 'Không tìm thấy cửa hàng';

function reservedSlugError(slug: string): BadRequestException {
  return new BadRequestException(
    `Tên cửa hàng tạo ra đường dẫn "${slug}" trùng với đường dẫn dành riêng của hệ thống. Vui lòng chọn tên khác.`,
  );
}

/** P2025: bản ghi cần update/delete không còn tồn tại. */
function isRecordNotFoundError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2025'
  );
}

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
      // Chặn slug trùng route tĩnh (me, admin) trước khi tìm slug trống hay ghi DB.
      if (isReservedShopSlug(baseSlug)) throw reservedSlugError(baseSlug);
      let slug = baseSlug;
      let counter = 1;

      while (await this.prisma.shop.findUnique({ where: { slug } })) {
        slug = `${baseSlug}-${counter}`;
        counter++;
      }

      // T3.1.1: đăng ký chỉ tạo shop PENDING và KHÔNG đụng tới roles của user (không cấp
      // SELLER, không xóa role nào). SELLER được cấp khi Admin duyệt shop sang ACTIVE
      // (adminUpdateShopStatus).
      const shop = await this.prisma.shop.create({
        data: {
          userId,
          name: dto.name,
          slug,
          description: dto.description,
          logo: dto.logo,
          status: ShopStatus.PENDING,
        },
      });

      return {
        message: 'Đăng ký cửa hàng thành công',
        data: shop,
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
        if (baseSlug !== shop.slug && isReservedShopSlug(baseSlug)) {
          throw reservedSlugError(baseSlug);
        }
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

  // 4. Trang shop công khai (T3). Không tồn tại / PENDING / BANNED / slug sai định dạng
  // → cùng một 404, để response không tiết lộ shop đang chờ duyệt hay bị khóa.
  async findPublicBySlug(slug: string) {
    if (!isWellFormedShopSlug(slug)) {
      // Slug sai định dạng không thể tồn tại: trả 404 luôn, không truy vấn DB.
      throw new NotFoundException(SHOP_NOT_FOUND);
    }
    try {
      const shop = await this.prisma.shop.findUnique({
        where: { slug, status: ShopStatus.ACTIVE },
        select: PUBLIC_SHOP_SELECT,
      });
      if (!shop) throw new NotFoundException(SHOP_NOT_FOUND);
      return { message: 'Lấy thông tin cửa hàng thành công', data: shop };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  // 5. Admin: danh sách shop có phân trang, lọc trạng thái, tìm theo tên (T3).
  async adminListShops(query: QueryAdminShopsDto) {
    const page = query.page ?? ADMIN_SHOPS_DEFAULT_PAGE;
    const limit = query.limit ?? ADMIN_SHOPS_DEFAULT_LIMIT;
    const where = buildAdminShopWhere(query);

    try {
      // Hai truy vấn song song cùng một where: một trang dữ liệu và tổng số bản ghi.
      const [shops, total] = await Promise.all([
        this.prisma.shop.findMany({
          where,
          select: ADMIN_SHOP_LIST_SELECT,
          orderBy: ADMIN_SHOP_SORT_ORDER,
          skip: (page - 1) * limit,
          take: limit,
        }),
        this.prisma.shop.count({ where }),
      ]);
      return {
        data: shops,
        meta: { total, page, limit, lastPage: Math.ceil(total / limit) },
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async adminUpdateShopStatus(shopId: string, status: ShopStatus) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const shop = await tx.shop.findUnique({ where: { id: shopId } });
        if (!shop) {
          throw new NotFoundException(SHOP_NOT_FOUND);
        }

        const updated = await tx.shop.update({
          where: { id: shopId },
          data: { status },
        });

        if (status === ShopStatus.ACTIVE) {
          const user = await tx.user.findUnique({ where: { id: shop.userId } });
          const currentRoles = user?.roles || [];
          if (!currentRoles.includes(UserRole.SELLER)) {
            await tx.user.update({
              where: { id: shop.userId },
              data: { roles: [...currentRoles, UserRole.SELLER] },
            });
          }
        }

        return {
          message: `Đã cập nhật trạng thái cửa hàng thành ${status}`,
          data: updated,
        };
      });
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      if (isRecordNotFoundError(error)) {
        throw new NotFoundException(SHOP_NOT_FOUND);
      }
      handlePrismaError(error);
    }
  }
}
