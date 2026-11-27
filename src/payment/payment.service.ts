import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PaymentStatus,
  PaymentMethod,
  Prisma,
  BankAccountOwnerType,
  OrderStatus,
} from '../../generated/prisma';
import { handlePrismaError } from '../../prisma/prisma-error.util';
import { UpsertBankAccountDto } from './dto/upsert-bank-account.dto';
import { buildVietQrUrl, calculateSplitAmounts } from './vietqr.util';

@Injectable()
export class PaymentService {
  constructor(private readonly prisma: PrismaService) {}

  async getPlatformBankAccount() {
    const account = await this.prisma.bankAccount.findFirst({
      where: {
        ownerType: BankAccountOwnerType.PLATFORM,
        shopId: null,
      },
    });

    return {
      message: 'Lấy thông tin tài khoản ngân hàng của sàn thành công',
      data: account,
    };
  }

  async upsertPlatformBankAccount(dto: UpsertBankAccountDto) {
    try {
      const existing = await this.prisma.bankAccount.findFirst({
        where: {
          ownerType: BankAccountOwnerType.PLATFORM,
          shopId: null,
        },
      });

      const payload = {
        ownerType: BankAccountOwnerType.PLATFORM,
        shopId: null,
        bankCode: dto.bankCode.trim().toUpperCase(),
        bankName: dto.bankName.trim(),
        accountNumber: dto.accountNumber.trim(),
        accountName: dto.accountName.trim(),
        qrImageUrl: dto.qrImageUrl?.trim() || null,
        isActive: dto.isActive ?? true,
      };

      const account = existing
        ? await this.prisma.bankAccount.update({
            where: { id: existing.id },
            data: payload,
          })
        : await this.prisma.bankAccount.create({ data: payload });

      return {
        message: 'Cập nhật tài khoản ngân hàng của sàn thành công',
        data: account,
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async getShopBankAccount(userId: string) {
    const shop = await this.requireActiveShop(userId);
    const account = await this.prisma.bankAccount.findUnique({
      where: { shopId: shop.id },
    });

    return {
      message: 'Lấy thông tin tài khoản nhận đối soát của cửa hàng thành công',
      data: account,
    };
  }

  async upsertShopBankAccount(userId: string, dto: UpsertBankAccountDto) {
    const shop = await this.requireActiveShop(userId);

    try {
      const account = await this.prisma.bankAccount.upsert({
        where: { shopId: shop.id },
        create: {
          ownerType: BankAccountOwnerType.SHOP,
          shopId: shop.id,
          bankCode: dto.bankCode.trim().toUpperCase(),
          bankName: dto.bankName.trim(),
          accountNumber: dto.accountNumber.trim(),
          accountName: dto.accountName.trim(),
          qrImageUrl: dto.qrImageUrl?.trim() || null,
          isActive: dto.isActive ?? true,
        },
        update: {
          ownerType: BankAccountOwnerType.SHOP,
          bankCode: dto.bankCode.trim().toUpperCase(),
          bankName: dto.bankName.trim(),
          accountNumber: dto.accountNumber.trim(),
          accountName: dto.accountName.trim(),
          qrImageUrl: dto.qrImageUrl?.trim() || null,
          isActive: dto.isActive ?? true,
        },
      });

      return {
        message: 'Cập nhật tài khoản nhận đối soát của cửa hàng thành công',
        data: account,
      };
    } catch (error) {
      handlePrismaError(error);
    }
  }
  async createPayment(orderId: string, method: PaymentMethod) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payment: true,
        items: {
          include: {
            productVariant: {
              include: {
                product: {
                  select: {
                    shop: {
                      select: { commissionRate: true },
                    },
                  },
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

    if (order.status === OrderStatus.CANCELLED) {
      return new BadRequestException(
        'Đơn hàng đã bị hủy, không thể thanh toán',
      );
    }

    const platformAccount = await this.prisma.bankAccount.findFirst({
      where: {
        ownerType: BankAccountOwnerType.PLATFORM,
        shopId: null,
        isActive: true,
      },
    });

    const bankId = platformAccount?.bankCode ?? 'MB';
    const bankName = platformAccount?.bankName ?? 'MB Bank';
    const accountNumber = platformAccount?.accountNumber ?? '012345678';
    const accountName = platformAccount?.accountName ?? 'CONG TY ECOMMERCE';

    const transferContent =
      order.payment?.paymentCode ??
      `TTDH ${order.id.replace(/-/g, '').substring(0, 8).toUpperCase()}`;

    const dynamicQrUrl =
      method === PaymentMethod.BANK_TRANSFER
        ? buildVietQrUrl({
            bankCode: bankId,
            accountNumber,
            accountName,
            amount: order.totalPrice,
            addInfo: transferContent,
          })
        : null;

    const qrCodeUrl =
      platformAccount?.qrImageUrl ||
      dynamicQrUrl ||
      order.payment?.qrCodeUrl ||
      null;

    const commissionRate =
      order.items[0]?.productVariant?.product?.shop?.commissionRate ?? 0.05;
    const split = calculateSplitAmounts(order.totalPrice, commissionRate);

    const payment = order.payment
      ? await this.prisma.payment.update({
          where: { id: order.payment.id },
          data: {
            method,
            paymentCode: transferContent,
            qrCodeUrl,
            commissionFee:
              order.payment.status === PaymentStatus.SUCCESS
                ? order.payment.commissionFee
                : split.commissionFee,
            shopNetAmount:
              order.payment.status === PaymentStatus.SUCCESS
                ? order.payment.shopNetAmount
                : split.shopNetAmount,
          },
        })
      : await this.prisma.payment.create({
          data: {
            orderId,
            amount: order.totalPrice,
            method,
            status: PaymentStatus.PENDING,
            paymentCode: transferContent,
            commissionFee: split.commissionFee,
            shopNetAmount: split.shopNetAmount,
            qrCodeUrl,
          },
        });

    return {
      message: 'Khởi tạo thông tin thanh toán thành công',
      data: {
        paymentId: payment.id,
        orderId: order.id,
        amount: order.totalPrice,
        transferContent,
        qrCodeUrl,
        uploadedQrImageUrl: platformAccount?.qrImageUrl ?? null,
        bankInfo: {
          bankId,
          bankName,
          accountNumber,
          accountName,
        },
        settlementPreview: {
          grossAmount: order.totalPrice,
          commissionRate,
          commissionFee: payment.commissionFee,
          shopNetAmount: payment.shopNetAmount,
        },
      },
    };
  }

  // Giả lập webhook hoặc API admin xác nhận dược chuyển khoản
  async confirmPayment(orderId: string, transactionNo: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new NotFoundException('Không tìm thấy đơn hàng');
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            payment: true,
            items: {
              include: {
                productVariant: {
                  include: {
                    product: {
                      select: { shop: { select: { commissionRate: true } } },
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
        if (order.status === OrderStatus.CANCELLED) {
          throw new BadRequestException(
            'Đơn hàng đã bị hủy, không thể xác nhận thanh toán',
          );
        }

        const commissionRate =
          order.items[0]?.productVariant?.product?.shop?.commissionRate ?? 0.05;
        const split = calculateSplitAmounts(order.totalPrice, commissionRate);
        const now = new Date();

        const updatedPayment = order.payment
          ? await tx.payment.update({
              where: { orderId },
              data: {
                status: PaymentStatus.SUCCESS,
                transactionNo:
                  transactionNo?.trim() || order.payment.transactionNo,
                commissionFee: split.commissionFee,
                shopNetAmount: split.shopNetAmount,
                paidAt: order.payment.paidAt ?? now,
              },
            })
          : await tx.payment.create({
              data: {
                orderId,
                amount: order.totalPrice,
                method: PaymentMethod.BANK_TRANSFER,
                status: PaymentStatus.SUCCESS,
                transactionNo: transactionNo?.trim() || null,
                commissionFee: split.commissionFee,
                shopNetAmount: split.shopNetAmount,
                paidAt: now,
              },
            });

        if (order.status === OrderStatus.PENDING) {
          await tx.order.update({
            where: { id: orderId },
            data: { status: OrderStatus.PROCESSING },
          });
        }

        return {
          message:
            'Xác nhận thanh toán thành công, đơn hàng chuyển sang trạng thái chuẩn bị hàng',
          data: updatedPayment,
        };
      });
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

  private async requireActiveShop(userId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { userId } });
    if (!shop || shop.status !== 'ACTIVE') {
      throw new ForbiddenException(
        'Bạn cần sở hữu một cửa hàng đã kích hoạt để thực hiện thao tác này',
      );
    }
    return shop;
  }
}
