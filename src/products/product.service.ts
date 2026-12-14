import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import slugify from 'slugify';
import { UpdateProductDto } from './dto/update-product.dto';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { Prisma, ShopStatus } from '../../generated/prisma';
import {
  PRODUCTS_DEFAULT_LIMIT,
  PRODUCTS_DEFAULT_PAGE,
  PRODUCTS_DEFAULT_SORT,
  QueryProductsDto,
} from './dto/query-products.dto';
import {
  PRODUCT_DETAIL_SELECT,
  PRODUCT_LIST_INCLUDE,
  PRODUCT_MANAGE_INCLUDE,
  PRODUCT_SORT_ORDER,
  buildProductListWhere,
  isWellFormedProductSlug,
  publicProductWhere,
} from './product-query';

const VARIANT_NOT_IN_PRODUCT_MESSAGE = 'Không tìm thấy bản ghi tương ứng';
const IMAGE_NOT_IN_PRODUCT_MESSAGE = 'Không tìm thấy bản ghi tương ứng';

const STOCK_ON_EXISTING_VARIANT_MESSAGE =
  'Không thể sửa tồn kho của biến thể đã có qua API sửa sản phẩm. Hãy dùng PATCH /inventory/variants/:variantId/stock (cộng/trừ theo delta).';

/** Cùng quy ước thứ tự khóa với OrderService.compareByVariantId: so sánh chuỗi thường. */
function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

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
          for (const [index, variant] of dto.variants.entries()) {
            const createdVariant = await tx.productVariant.create({
              data: {
                productId: product.id,
                sizeId: variant.sizeId,
                colorId: variant.colorId,
                price: variant.price,
                sku: `SKU-${product.id.slice(0, 6)}-${index}-${Date.now()}`,
              },
            });

            await tx.inventory.create({
              data: {
                productVariantId: createdVariant.id,
                stock: variant.stock,
              },
            });
          }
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
        return tx.product.findUnique({
          where: { id: product.id },
          include: {
            images: { orderBy: { sortOrder: 'asc' } },
            variants: {
              include: {
                size: true,
                color: true,
                inventory: true,
              },
            },
          },
        });
      });
      return {
        message: 'Tao sân phẩm thành công ',
        data: newProduct,
      };
    } catch (error) {
      if (
        error instanceof ForbiddenException ||
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      handlePrismaError(error);
    }
  }

  // 2. Lấy danh sách product công khai: phân trang, tìm kiếm, lọc, sắp xếp (T2).
  // `query` đã qua QueryProductsDto (ValidationPipe), nên page/limit/sort luôn hợp lệ.
  async findAll(query: QueryProductsDto) {
    const page = query.page ?? PRODUCTS_DEFAULT_PAGE;
    const limit = query.limit ?? PRODUCTS_DEFAULT_LIMIT;
    const sort = query.sort ?? PRODUCTS_DEFAULT_SORT;
    const skip = (page - 1) * limit;
    const where = buildProductListWhere(query);

    try {
      // chạy song song 2 câu lệnh: lấy dữ liệu và đếm tổng số bản ghi (cùng một where)
      const [products, total] = await Promise.all([
        this.prisma.product.findMany({
          where,
          skip,
          take: limit,
          include: PRODUCT_LIST_INCLUDE,
          orderBy: PRODUCT_SORT_ORDER[sort],
        }),
        this.prisma.product.count({ where }),
      ]);
      return {
        data: products,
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

  // 3. Chi tiết sản phẩm CÔNG KHAI theo ID (T2.1): cùng điều kiện công khai và cùng dữ
  // liệu với findBySlug. Không tồn tại / DRAFT / ARCHIVED / shop không ACTIVE → cùng 404.
  async findPublicById(id: string) {
    return this.findPublicDetail({ id });
  }

  // 3b. Chi tiết sản phẩm công khai theo slug (T2).
  async findBySlug(slug: string) {
    if (!isWellFormedProductSlug(slug)) {
      // Slug sai định dạng không thể tồn tại: trả 404 luôn, không truy vấn DB.
      throw new NotFoundException('Không tìm thấy sản phẩm');
    }
    return this.findPublicDetail({ slug });
  }

  private async findPublicDetail(key: { id: string } | { slug: string }) {
    try {
      const product = await this.prisma.product.findUnique({
        // Tra theo khóa unique, kèm điều kiện công khai (AND) dùng chung với danh sách.
        where: { ...key, AND: publicProductWhere() },
        select: PRODUCT_DETAIL_SELECT,
      });
      if (!product) {
        throw new NotFoundException('Không tìm thấy sản phẩm');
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

  // 3c. Chi tiết để CHỦ SHOP sửa sản phẩm (GET /seller/products/:id, T2.1): mọi trạng thái
  // sản phẩm, mọi biến thể. Quyền sở hữu kiểm tra như PATCH/DELETE (404 nếu không tồn tại,
  // 403 nếu thuộc shop khác).
  async findOneForOwner(userId: string, productId: string) {
    await this.verifyProductOwnership(userId, productId);
    try {
      const product = await this.prisma.product.findUnique({
        where: { id: productId },
        include: PRODUCT_MANAGE_INCLUDE,
      });
      if (!product) {
        throw new NotFoundException(
          `Không tìm thấy sản phẩm với ID: ${productId}`,
        );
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

  // Hàm phụ trợ kiểm tra xem user có quyền sở hữu sản phẩm này không
  private async verifyProductOwnership(userId: string, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { shop: true },
    });

    if (!product) {
      throw new NotFoundException(
        `Không tìm thấy sản phẩm với ID: ${productId}`,
      );
    }

    // Nếu user là chủ shop sở hữu sản phẩm thì hợp lệ
    if (product.shop.userId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền chỉnh sửa sản phẩm của cửa hàng khác',
      );
    }

    if (product.shop.status !== ShopStatus.ACTIVE) {
      throw new ForbiddenException(
        'Cửa hàng của bạn cần được kích hoạt để quản lý sản phẩm',
      );
    }

    return product;
  }

  // 4 cập nhật product
  async update(userId: string, productId: string, dto: UpdateProductDto) {
    // Kiểm tra quyền sở hữu trước khi cho phép sửa
    await this.verifyProductOwnership(userId, productId);

    try {
      let newSlug: string | undefined;
      if (dto.name) {
        const baseSlug = slugify(dto.name, {
          lower: true,
          strict: true,
          locale: 'vi',
        });

        let slug = baseSlug;
        let checkSlug = await this.prisma.product.findFirst({
          where: { slug, NOT: { id: productId } },
        });

        let counter = 1;
        while (checkSlug) {
          slug = `${baseSlug}-${counter}`;
          checkSlug = await this.prisma.product.findFirst({
            where: { slug, NOT: { id: productId } },
          });
          counter++;
        }
        newSlug = slug;
      }

      const updatedProduct = await this.prisma.$transaction(async (tx) => {
        // F5: mọi biến thể đã có (có id) phải thuộc đúng sản phẩm trong URL — sản phẩm mà
        // verifyProductOwnership đã xác minh. Kiểm tra trước mọi lệnh ghi; sai một ID là từ
        // chối cả request, không ghi gì.
        const incomingVariantIds = (dto.variants ?? [])
          .filter((v) => Boolean(v.id))
          .map((v) => v.id!);
        await this.assertVariantsBelongToProduct(
          tx,
          productId,
          incomingVariantIds,
        );

        // F5b: tương tự cho ảnh đã có (có id), cũng trước mọi lệnh ghi.
        const incomingImageIds = (dto.images ?? [])
          .filter((img) => Boolean(img.id))
          .map((img) => img.id!);
        await this.assertImagesBelongToProduct(tx, productId, incomingImageIds);

        // F1: biến thể đã có (có id) không được kèm `stock`. Kiểm tra sau F5/F5b (ID ngoài quyền
        // vẫn nhận 404 như trước) và trước mọi lệnh ghi: từ chối cả request, không ghi gì.
        if ((dto.variants ?? []).some((v) => v.id && v.stock !== undefined)) {
          throw new BadRequestException(STOCK_ON_EXISTING_VARIANT_MESSAGE);
        }

        await tx.product.update({
          where: { id: productId },
          data: {
            name: dto.name,
            slug: newSlug,
            description: dto.description,
            categoryId: dto.categoryId,
            brandId: dto.brandId,
            status: dto.status,
            price: dto.price,
          },
        });

        if (dto.variants) {
          const variantsToRemove = await tx.productVariant.findMany({
            where: {
              productId,
              id: { notIn: incomingVariantIds },
            },
            include: {
              _count: { select: { orderItems: true } },
            },
          });

          for (const rem of variantsToRemove) {
            if (rem._count.orderItems > 0) {
              throw new BadRequestException(
                `Biến thể SKU ${rem.sku} đã có đơn hàng, không thể xóa`,
              );
            }
          }

          if (variantsToRemove.length > 0) {
            const removeIds = variantsToRemove
              .map((v) => v.id)
              .sort(compareIds);
            await this.lockInventoriesForDelete(tx, removeIds);

            // Kiểm tra lại sau khi đã giữ khóa tồn kho: một checkout đang trừ kho các biến thể
            // này có thể vừa commit đơn. Checkout phải trừ kho trước khi tạo dòng đơn, nên khi
            // đã giữ các dòng inventories thì không còn đơn mới nào cho các biến thể này.
            const ordered = await tx.orderItem.findFirst({
              where: { productVariantId: { in: removeIds } },
              select: { productVariant: { select: { sku: true } } },
            });
            if (ordered) {
              throw new BadRequestException(
                `Biến thể SKU ${ordered.productVariant.sku} đã có đơn hàng, không thể xóa`,
              );
            }

            await tx.productVariant.deleteMany({
              where: {
                productId,
                id: { in: removeIds },
              },
            });
          }

          for (const [index, v] of dto.variants.entries()) {
            if (v.id) {
              // Lọc thêm theo productId (phòng thủ nhiều lớp): ID đã được xác minh ở đầu
              // transaction; nếu không khớp, Prisma ném P2025 → 404 như ID không tồn tại.
              await tx.productVariant.update({
                where: { id: v.id, productId },
                data: {
                  sizeId: v.sizeId,
                  colorId: v.colorId,
                  price: v.price,
                },
              });
              // F1: không ghi tồn kho ở đây (xem STOCK_ON_EXISTING_VARIANT_MESSAGE).
            } else {
              const createdVariant = await tx.productVariant.create({
                data: {
                  productId,
                  sizeId: v.sizeId!,
                  colorId: v.colorId!,
                  price: v.price!,
                  sku: `SKU-${productId.slice(0, 4)}-new-${index}-${Date.now()}`,
                },
              });
              await tx.inventory.create({
                data: {
                  productVariantId: createdVariant.id,
                  stock: v.stock ?? 0,
                },
              });
            }
          }
        }

        if (dto.images) {
          await tx.productImage.deleteMany({
            where: {
              productId,
              id: { notIn: incomingImageIds },
            },
          });

          for (const [index, img] of dto.images.entries()) {
            if (img.id) {
              // Lọc thêm theo productId (phòng thủ nhiều lớp): ID đã được xác minh ở đầu
              // transaction; nếu không khớp, Prisma ném P2025 → 404 như ID không tồn tại.
              await tx.productImage.update({
                where: { id: img.id, productId },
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
                  productId,
                  url: img.url!,
                  alt: img.alt,
                  sortOrder: img.sortOrder ?? index,
                  primarySlot: img.primarySlot,
                },
              });
            }
          }
        }
        return tx.product.findUnique({
          where: { id: productId },
          include: {
            images: { orderBy: { sortOrder: 'asc' } },
            variants: {
              include: {
                size: true,
                color: true,
                inventory: true,
              },
            },
          },
        });
      });

      return {
        message: 'Cập nhật sản phẩm thành công',
        data: updatedProduct,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException ||
        error instanceof BadRequestException
      )
        throw error;
      handlePrismaError(error);
    }
  }

  /**
   * Xác minh mọi ID biến thể đều thuộc `productId`. Một truy vấn, lọc theo cả id và productId;
   * ID trùng nhau chỉ tính một lần. Thiếu ID nào (không tồn tại hoặc thuộc sản phẩm/shop khác)
   * thì ném 404 với cùng thông điệp như ID không tồn tại, không nêu biến thể thuộc về đâu.
   */
  private async assertVariantsBelongToProduct(
    tx: Prisma.TransactionClient,
    productId: string,
    variantIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(variantIds)];
    if (uniqueIds.length === 0) return;

    const owned = await tx.productVariant.findMany({
      where: { id: { in: uniqueIds }, productId },
      select: { id: true },
    });
    if (owned.length !== uniqueIds.length) {
      throw new NotFoundException(VARIANT_NOT_IN_PRODUCT_MESSAGE);
    }
  }

  private async lockInventoriesForDelete(
    tx: Prisma.TransactionClient,
    variantIds: string[],
  ): Promise<void> {
    if (variantIds.length === 0) return;
    await tx.$queryRaw`SELECT id FROM inventories WHERE product_variant_id IN (${Prisma.join(variantIds)}) ORDER BY product_variant_id COLLATE "C" FOR UPDATE`;
  }

  private async assertImagesBelongToProduct(
    tx: Prisma.TransactionClient,
    productId: string,
    imageIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(imageIds)];
    if (uniqueIds.length === 0) return;

    const owned = await tx.productImage.findMany({
      where: { id: { in: uniqueIds }, productId },
      select: { id: true },
    });
    if (owned.length !== uniqueIds.length) {
      throw new NotFoundException(IMAGE_NOT_IN_PRODUCT_MESSAGE);
    }
  }

  // 5 xóa product
  async remove(id: string, productId: string) {
    await this.verifyProductOwnership(id, productId);

    try {
      // chuyển trạng thái sản phảm thành ARCHIVED thay vì delete
      const archivedProduct = await this.prisma.product.update({
        where: { id: productId },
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
