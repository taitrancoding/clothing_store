import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import slugify from 'slugify';
import { UpdateProductDto } from './dto/update-product.dto';
import { handlePrismaError } from '../../prisma/prisma-error.util';

@Injectable()
export class ProductService {
  // Inject prismaService vao de giao tiep voi db
  constructor(private readonly prisma: PrismaService) {}

  // 1. Tạo product
  async create(userId: string, dto: CreateProductDto) {
    try {
      // xử lý slug tự động và chống trùng lặp
      const baseSlug = slugify(dto.name, {
        lower: true,
        strict: true,
        locale: 'vi',
      });
      // kiểm tra slug đã có tồn tại chưa
      let slug = baseSlug;
      let existingProduct = await this.prisma.product.findUnique({
        where: { slug },
      });

      const shop = await this.prisma.shop.findUnique({
        where: { userId },
      });

      if (!shop || shop.status !== 'ACTIVE') {
        throw new ForbiddenException(
          'Bạn cần sở hữu một cửa hàng đã kích hoạt để đăng bán sản phẩm',
        );
      }

      // nếu trùng slug, cộng thêm 1 chuỗi nhẫu nhiên hoặc số đếm cở cuối để không bị unique constraint
      let counter = 1;
      while (existingProduct) {
        slug = `${baseSlug}-${counter}`;
        existingProduct = await this.prisma.product.findUnique({
          where: { slug },
        });
        counter++;
      }

      // Dùng trasaction để lưu
      // prisma.$transaction giúp gộp nhiều câu lênh SQL
      const newProduct = await this.prisma.$transaction(async (tx) => {
        // tạo sẳn phẩm chính
        const product = await tx.product.create({
          data: {
            name: dto.name,
            slug: slug,
            shopId: shop.id,
            price: dto.price,
            description: dto.description,
            categoryId: dto.categoryId,
            brandId: dto.brandId,
            status: dto.status ?? 'ACTIVE',
          },
        });

        // tạo danh sách variants
        if (dto.variants && dto.variants.length > 0) {
          // chuẩn bị dữ liệu mảng variants, gắn thêm productId vừa tạo vào từng item
          const variantData = dto.variants.map((variant, index) => ({
            productId: product.id,
            sizeId: variant.sizeId,
            colorId: variant.colorId,
            price: variant.price,
            // tự dộng sinh mã SKU độc lập để không bị lỗi thiếu trường bắt buộc
            sku: `SKU-${product.id.slice(0, 6)}-${index}-${Date.now()}`,
          }));

          // dùng createMany để thêm nhiều variant tối ưu
          await tx.productVariant.createMany({
            data: variantData,
          });
        }

        // Tạo danh sách hình ảnh
        if (dto.images && dto.images.length > 0) {
          const imageData = dto.images.map((image) => ({
            productId: product.id,
            url: image.url,
            alt: image.alt,
            sortOrder: image.sortOrder ?? 0,
            primarySlot: image.primarySlot,
          }));

          await tx.productImage.createMany({
            data: imageData,
          });
        }
        return product;
      });
      return {
        message: 'Tao sân phẩm thành công ',
        data: newProduct,
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  // 2. Lấy danh sách product
  async findAll(query: {
    page?: number;
    limit?: number;
    categoryId?: string;
    brandId?: string;
    search?: string;
  }) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }
    if (query.brandId) {
      where.brandId = query.brandId;
    }

    if (query.search) {
      where.name = {
        contains: query.search,
        mode: 'insensitive',
      };
    }

    try {
      // chạy song song 2 câu lệnh: lấy dữ liệu và điếm tổng số lượng bản ghi
      const [products, total] = await Promise.all([
        this.prisma.product.findMany({
          where,
          skip,
          take: limit,
          include: {
            category: true,
            brand: true,
            images: {
              orderBy: { sortOrder: 'asc' },
            },
            variants: true,
          },
          orderBy: { createdAt: 'desc' }, //sản phẩm mới tạo sẽ lên đầu
        }),
        this.prisma.product.count({ where }),
      ]);
      return {
        data: products,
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

  // 3 láy product theo id
  async findOne(id: string) {
    try {
      const product = await this.prisma.product.findUnique({
        where: { id },
        include: {
          category: true,
          brand: true,
          images: {
            orderBy: { sortOrder: 'asc' },
          },
          variants: {
            include: {
              size: true,
              color: true,
            },
          },
        },
      });
      if (!product) {
        throw new NotFoundException(`Không tìm thấy sản phẩm với ID: ${id}`);
      }
      return {
        message: 'Lấy chi tiết sản phẩm thành công',
        data: product,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  // 4 cập nhật product
  async update(id: string, dto: UpdateProductDto) {
    await this.findOne(id);

    try {
      // xử lý tạo slug nếu tên
      // sản phẩm thay đổi
      let newSlug = undefined;
      if (dto.name) {
        const baseSlug = slugify(dto.name, {
          lower: true,
          strict: true,
          locale: 'vi',
        });

        // kiểm tra trùng slug tương tự lúc tạo
        let slug = baseSlug;
        let checkSlug = await this.prisma.product.findFirst({
          where: { slug, NOT: { id } },
        });

        let counter = 1;
        while (checkSlug) {
          slug = `${baseSlug}-${counter}`;
          checkSlug = await this.prisma.product.findFirst({
            where: { slug, NOT: { id } },
          });
          counter++;
        }
        newSlug = slug;
      }

      const updatedProduct = await this.prisma.$transaction(async (tx) => {
        // cập nhật product
        const product = await tx.product.update({
          where: { id },
          data: {
            name: dto.name,
            slug: newSlug,
            description: dto.description,
            categoryId: dto.categoryId,
            brandId: dto.brandId,
          },
        });

        if (dto.variants) {
          // Lấy danh sách ID các biến thể mà Client gửi lên
          const incomingVariantIds = dto.variants
            .filter((v) => v.id)
            .map((v) => v.id);

          // 1. Xóa những biến thể cũ có trong DB nhưng không xuất hiện trong danh sách của Client
          await tx.productVariant.deleteMany({
            where: {
              productId: id,
              id: { notIn: incomingVariantIds },
            },
          });

          // 2. Duyệt qua từng item để phân loại Update hay Create
          for (const [index, v] of dto.variants.entries()) {
            if (v.id) {
              // Nếu có ID -> Cập nhật biến thể cũ đó
              await tx.productVariant.update({
                where: { id: v.id },
                data: {
                  sizeId: v.sizeId,
                  colorId: v.colorId,
                  price: v.price,
                },
              });
            } else {
              // Nếu không có ID -> Tạo mới biến thể bổ sung
              await tx.productVariant.create({
                data: {
                  productId: id,
                  sizeId: v.sizeId!,
                  colorId: v.colorId!,
                  price: v.price!,
                  sku: `SKU-${id.slice(0, 4)}-new-${index}-${Date.now()}`,
                },
              });
            }
          }
        }

        // xử lý image
        if (dto.images) {
          const incomingImageIds = dto.images
            .filter((img) => img.id)
            .map((img) => img.id);

          await tx.productImage.deleteMany({
            where: {
              productId: id,
              id: { notIn: incomingImageIds },
            },
          });

          for (const [index, img] of dto.images.entries()) {
            if (img.id) {
              await tx.productImage.update({
                where: { id: img.id },
                data: {
                  url: img.url,
                  alt: img.alt,
                  sortOrder: img.sortOrder ?? index,
                  primarySlot: img.primarySlot,
                },
              });
            } else {
              await tx.productImage.create({
                data: {
                  productId: id,
                  url: img.url!,
                  alt: img.alt,
                  sortOrder: img.sortOrder ?? index,
                  primarySlot: img.primarySlot,
                },
              });
            }
          }
        }
        return product;
      });
      return {
        message: 'Cập nhật sản phẩm thành công',
        data: updatedProduct,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  // 5 xóa product
  async remove(id: string) {
    await this.findOne(id);

    try {
      // chuyển trạng thái sản phảm thành ARCHIVED thay vì delete
      const archivedProduct = await this.prisma.product.update({
        where: { id },
        data: {
          status: 'ARCHIVED',
        },
      });
      return {
        message:
          'Đã chuyển sản phẩm vào trạng thái lưu trữ thành công (xóa mềm)',
        data: archivedProduct,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }
}
