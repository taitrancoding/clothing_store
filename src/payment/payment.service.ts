import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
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
import {
  PAYMENT_CODE_MAX_ATTEMPTS,
  generatePaymentCode,
  isPaymentCodeUniqueViolation,
} from './payment-code';
import { PayoutStatus } from '../../generated/prisma';
import { CreatePayoutDto } from './dto/create-payout.dto';
import { CompletePayoutDto } from './dto/complete-payout.dto';

const PLATFORM_ACCOUNT_WHERE = {
  ownerType: BankAccountOwnerType.PLATFORM,
  shopId: null,
};

/** Tài khoản đang bật trước, rồi tới tài khoản được sửa gần nhất. */
const PLATFORM_ACCOUNT_ORDER: Prisma.BankAccountOrderByWithRelationInput[] = [
  { isActive: 'desc' },
  { updatedAt: 'desc' },
];

const PLATFORM_ACCOUNT_LOCK = 'platform-bank-account';

/** Bỏ khoảng trắng, dấu chấm và gạch ngang; ký tự khác giữ nguyên. */
function normalizeAccountNumber(value: string): string {
  return value.replace(/[\s.-]/g, '');
}

/** Số tài khoản nội địa: 6–30 chữ số sau chuẩn hóa. */
function isValidAccountNumber(value: string): boolean {
  return /^[0-9]{6,30}$/.test(normalizeAccountNumber(value));
}

type BankAccountIdentity = { bankCode: string; accountNumber: string };

/** Cùng ngân hàng và cùng số tài khoản, không kể khoảng trắng, dấu chấm hay gạch (QĐ-19). */
function isSameBankAccount(
  a: BankAccountIdentity,
  b: BankAccountIdentity,
): boolean {
  const key = ({ bankCode, accountNumber }: BankAccountIdentity) =>
    `${bankCode.trim().toUpperCase()}:${normalizeAccountNumber(accountNumber)}`;
  return key(a) === key(b);
}

interface ReceivingAccount {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

/** Cột nội bộ của snapshot, không trả ra API. */
const RECEIVING_SNAPSHOT_OMIT = {
  receivingBankAccountId: true,
  receivingBankCode: true,
  receivingAccountNumber: true,
  receivingAccountName: true,
  receivingSnapshotAt: true,
} satisfies Prisma.PaymentOmit;

/** Tài khoản đã phát trong QR đầu tiên của Payment; null khi Payment chưa có snapshot. */
function snapshotAccount(payment: {
  receivingBankCode: string | null;
  receivingAccountNumber: string | null;
  receivingAccountName: string | null;
  receivingBankAccount: { bankName: string } | null;
}): ReceivingAccount | null {
  const {
    receivingBankAccount,
    receivingBankCode: bankCode,
    receivingAccountNumber: accountNumber,
    receivingAccountName: accountName,
  } = payment;
  if (!receivingBankAccount || !bankCode || !accountNumber || !accountName) {
    return null;
  }
  return {
    bankCode,
    bankName: receivingBankAccount.bankName,
    accountNumber,
    accountName,
  };
}

/** Các trường tài khoản sàn bắt buộc phải có giá trị để dựng QR và `bankInfo`. */
function hasReceivingAccountDetails(account: ReceivingAccount): boolean {
  return [
    account.bankCode,
    account.bankName,
    normalizeAccountNumber(account.accountNumber),
    account.accountName,
  ].every((value) => value.trim().length > 0);
}

@Injectable()
export class PaymentService {
  constructor(private readonly prisma: PrismaService) {}

  async getPlatformBankAccount() {
    const account = await this.prisma.bankAccount.findFirst({
      where: PLATFORM_ACCOUNT_WHERE,
      orderBy: PLATFORM_ACCOUNT_ORDER,
    });

    return {
      message: 'Lấy thông tin tài khoản ngân hàng của sàn thành công',
      data: account,
    };
  }

  /**
   * Đổi ngân hàng hoặc số tài khoản thì bật dòng khác (dòng mới, hoặc dòng cũ của chính tài khoản đó)
   * và tắt dòng đang dùng, không ghi đè: khách có thể đã chuyển tiền theo QR của tài khoản cũ.
   */
  async upsertPlatformBankAccount(dto: UpsertBankAccountDto) {
    if (!isValidAccountNumber(dto.accountNumber)) {
      throw new BadRequestException(
        'Số tài khoản phải gồm 6–30 chữ số, có thể ngăn cách bằng khoảng trắng, dấu chấm hoặc gạch ngang',
      );
    }

    const payload = {
      ...PLATFORM_ACCOUNT_WHERE,
      bankCode: dto.bankCode.trim().toUpperCase(),
      bankName: dto.bankName.trim(),
      accountNumber: normalizeAccountNumber(dto.accountNumber),
      accountName: dto.accountName.trim(),
      qrImageUrl: dto.qrImageUrl?.trim() || null,
      isActive: dto.isActive ?? true,
    };

    try {
      const account = await this.prisma.$transaction(async (tx) => {
        // Khóa theo tên vì lần cấu hình đầu tiên chưa có dòng nào để khóa bằng FOR UPDATE.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${PLATFORM_ACCOUNT_LOCK}))`;

        const accounts = await tx.bankAccount.findMany({
          where: PLATFORM_ACCOUNT_WHERE,
          orderBy: PLATFORM_ACCOUNT_ORDER,
        });
        const target = accounts.find((item) =>
          isSameBankAccount(item, payload),
        );
        const replacedIds = accounts
          .filter((item) => item.isActive && item.id !== target?.id)
          .map((item) => item.id);

        if (replacedIds.length > 0) {
          await tx.bankAccount.updateMany({
            where: { id: { in: replacedIds } },
            data: { isActive: false },
          });
        }

        return target
          ? tx.bankAccount.update({ where: { id: target.id }, data: payload })
          : tx.bankAccount.create({ data: payload });
      });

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
  async createPayment(actorId: string, orderId: string, method: PaymentMethod) {
    // Lỗi unique làm hỏng transaction PostgreSQL đang mở, nên khi mã mới trùng thì chạy lại
    // cả transaction (đã rollback) chứ không thử lại câu INSERT bên trong.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction((tx) =>
          this.createPaymentForOwnedOrder(tx, actorId, orderId, method),
        );
      } catch (error) {
        if (!isPaymentCodeUniqueViolation(error)) {
          throw error;
        }
        if (attempt >= PAYMENT_CODE_MAX_ATTEMPTS) {
          throw new ServiceUnavailableException(
            'Không tạo được mã thanh toán, vui lòng thử lại sau',
          );
        }
      }
    }
  }

  private async createPaymentForOwnedOrder(
    tx: Prisma.TransactionClient,
    actorId: string,
    orderId: string,
    method: PaymentMethod,
  ) {
    // Đơn của người khác nhận cùng 404 với đơn không tồn tại, và không bị khóa.
    const owned = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} AND "userId" = ${actorId} FOR UPDATE`,
    );
    if (owned.length === 0) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        payment: {
          include: { receivingBankAccount: { select: { bankName: true } } },
        },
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
      throw new BadRequestException('Đơn hàng đã bị hủy, không thể thanh toán');
    }

    if (order.payment && order.payment.method !== method) {
      throw new BadRequestException(
        `Đơn hàng đã chọn phương thức thanh toán ${order.payment.method}, không thể đổi sang ${method}`,
      );
    }

    // Kiểm tra trên dữ liệu vừa đọc lại SAU khóa `orders`, trước khi đọc tài khoản sàn và ghi Payment.
    if (order.payment) {
      this.assertPaymentQrIssuable(order.payment);
    }

    // Đã có snapshot thì không bao giờ lấy tài khoản khác: khách có thể đã chuyển theo QR cũ.
    const issued = order.payment ? snapshotAccount(order.payment) : null;
    if (issued && !isValidAccountNumber(issued.accountNumber)) {
      throw new ConflictException(
        'Mã thanh toán của đơn hàng này gắn với số tài khoản không hợp lệ, vui lòng liên hệ hỗ trợ',
      );
    }
    const issuing =
      !issued && method === PaymentMethod.BANK_TRANSFER
        ? await this.lockIssuingAccount(tx)
        : null;
    const account =
      issued ??
      issuing?.account ??
      (method === PaymentMethod.COD
        ? await tx.bankAccount.findFirst({
            where: { ...PLATFORM_ACCOUNT_WHERE, isActive: true },
          })
        : null);

    // Fail closed: không có tài khoản sàn ACTIVE đủ thông tin thì không phát hành QR/bankInfo
    // và không ghi Payment.
    if (!account || !hasReceivingAccountDetails(account)) {
      throw new ServiceUnavailableException(
        'Sàn chưa cấu hình tài khoản ngân hàng nhận thanh toán, vui lòng thử lại sau',
      );
    }

    if (issuing && !isValidAccountNumber(issuing.account.accountNumber)) {
      throw new ServiceUnavailableException(
        'Tài khoản ngân hàng nhận thanh toán của sàn chưa hợp lệ, vui lòng thử lại sau',
      );
    }

    const { bankCode: bankId, bankName, accountName } = account;
    // Dòng tài khoản hoặc snapshot lưu trước S4.1 có thể còn dấu phân cách; không sửa dữ liệu đã lưu.
    const accountNumber = normalizeAccountNumber(account.accountNumber);
    const receivingSnapshot = issuing
      ? {
          receivingBankAccountId: issuing.account.id,
          receivingBankCode: bankId,
          receivingAccountNumber: accountNumber,
          receivingAccountName: accountName,
          receivingSnapshotAt: issuing.lockedAt,
        }
      : {};

    // Payment cũ giữ nguyên mã đã phát (kể cả dạng `TTDH …`), vì khách có thể đã chuyển theo mã đó.
    const transferContent = order.payment?.paymentCode ?? generatePaymentCode();

    // QR tĩnh do admin upload không chứa số tiền và mã, nên không dùng cho khách; COD không có QR.
    const qrCodeUrl =
      method === PaymentMethod.BANK_TRANSFER
        ? buildVietQrUrl({
            bankCode: bankId,
            accountNumber,
            accountName,
            amount: order.totalPrice,
            addInfo: transferContent,
          })
        : null;

    const commissionRate =
      order.items[0]?.productVariant?.product?.shop?.commissionRate ?? 0.05;
    const split = calculateSplitAmounts(order.totalPrice, commissionRate);

    const payment = order.payment
      ? await tx.payment.update({
          where: { id: order.payment.id },
          data: {
            ...receivingSnapshot,
            paymentCode: transferContent,
            qrCodeUrl,
            commissionFee: split.commissionFee,
            shopNetAmount: split.shopNetAmount,
          },
        })
      : await tx.payment.create({
          data: {
            ...receivingSnapshot,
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
        uploadedQrImageUrl: null,
        bankInfo: {
          bankId,
          bankName,
          accountNumber,
          accountName,
        },
      },
    };
  }

  /**
   * Tài khoản sàn đang bật, giữ tới hết transaction: ADMIN không đổi được tài khoản cho tới khi snapshot
   * đã COMMIT. Khóa tên dùng chung với ADMIN lấy trước khóa dòng, vì chỉ khóa dòng thì gặp deadlock khi
   * ADMIN đổi A → B → A. Đọc lại một lần (N-15) cho trường hợp dòng bị sửa ngoài luồng ADMIN.
   */
  private async lockIssuingAccount(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${PLATFORM_ACCOUNT_LOCK}))`;

    const query = Prisma.sql`
      SELECT id, clock_timestamp() AS "lockedAt" FROM bank_accounts
       WHERE owner_type = 'PLATFORM' AND shop_id IS NULL AND is_active
       ORDER BY updated_at DESC LIMIT 1 FOR SHARE`;
    type Locked = { id: string; lockedAt: Date }[];

    let [locked] = await tx.$queryRaw<Locked>(query);
    if (!locked) {
      [locked] = await tx.$queryRaw<Locked>(query);
    }
    if (!locked) {
      return null;
    }
    const account = await tx.bankAccount.findUniqueOrThrow({
      where: { id: locked.id },
    });
    return { account, lockedAt: locked.lockedAt };
  }

  /**
   * Chỉ Payment PENDING, chưa nằm trong đợt chi trả, được phát lại mã và QR. Trạng thái khác trả 409
   * và không ghi gì: không đổi mã, QR hay phí.
   */
  private assertPaymentQrIssuable(payment: {
    status: PaymentStatus;
    payoutId: string | null;
  }): void {
    if (payment.status === PaymentStatus.SUCCESS) {
      throw new ConflictException(
        'Đơn hàng này đã được thanh toán, không cần tạo mã thanh toán mới',
      );
    }
    if (payment.status !== PaymentStatus.PENDING) {
      throw new ConflictException(
        `Thanh toán của đơn hàng đang ở trạng thái ${payment.status}, không thể tạo mã thanh toán`,
      );
    }
    if (payment.payoutId) {
      throw new ConflictException(
        'Không thể tạo mã thanh toán cho đơn hàng này, vui lòng liên hệ hỗ trợ',
      );
    }
  }

  // Giả lập webhook hoặc API admin xác nhận dược chuyển khoản
  async confirmPayment(orderId: string, transactionNo?: string) {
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

        // Kiểm tra trên dữ liệu vừa đọc lại SAU khóa `orders`: hai lần xác nhận đồng thời chạy lần
        // lượt, lần sau thấy SUCCESS của lần trước và bị từ chối trước khi ghi bất cứ gì.
        if (order.payment) {
          this.assertPaymentConfirmable(order.payment);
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
              omit: RECEIVING_SNAPSHOT_OMIT,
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
              omit: RECEIVING_SNAPSHOT_OMIT,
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

  /**
   * Chỉ Payment PENDING, chưa nằm trong đợt chi trả, được xác nhận. Trạng thái khác trả 409 và
   * không ghi gì: không đổi transactionNo, không tính lại phí, không đụng đợt chi trả.
   */
  private assertPaymentConfirmable(payment: {
    status: PaymentStatus;
    payoutId: string | null;
  }): void {
    if (payment.status === PaymentStatus.SUCCESS) {
      throw new ConflictException(
        'Thanh toán của đơn hàng này đã được xác nhận trước đó',
      );
    }
    if (payment.status !== PaymentStatus.PENDING) {
      throw new ConflictException(
        `Thanh toán của đơn hàng đang ở trạng thái ${payment.status}, không thể xác nhận`,
      );
    }
    if (payment.payoutId) {
      throw new ConflictException(
        'Khoản thanh toán của đơn này đã nằm trong đợt chi trả cho shop',
      );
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

  // --- 5. ĐỐI SOÁT DOANH THU & CHI TRẢ LỢI NHUẬN CHO SHOP (SHOP PAYOUT) ---

  // Xem shop có bao nhiêu đơn hoàn tất mà chưa trả tiền
  async getShopSettlementSummary(userId: string) {
    const shop = await this.requireActiveShop(userId);
    return this.buildShopSettlementSummary(shop.id);
  }

  // Admin xem có bao nhiêu đơn chưa trả tiền
  async getAdminShopSettlementSummary(shopId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) {
      throw new NotFoundException('Không tìm thấy cửa hàng');
    }
    return this.buildShopSettlementSummary(shop.id);
  }

  // Lấy danh sách lịch sử thanh toán
  async listShopPayouts(userId: string) {
    const shop = await this.requireActiveShop(userId);
    const payouts = await this.prisma.shopPayout.findMany({
      where: { shopId: shop.id },
      include: {
        bankAccount: true,
        _count: { select: { payments: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      message: 'Lấy danh sách đợt chi trả của cửa hàng thành công',
      data: payouts,
    };
  }

  // Admin lấy toàn bộ lịch sử giao dịch của các shop
  async listAdminPayouts(shopId?: string) {
    const payouts = await this.prisma.shopPayout.findMany({
      where: shopId ? { shopId } : undefined,
      include: {
        shop: { select: { id: true, name: true, slug: true } },
        bankAccount: true,
        _count: { select: { payments: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      message: 'Lấy danh sách đợt chi trả thành công',
      data: payouts,
    };
  }

  // Tạo chuyển tiền cho các shop
  async createShopPayout(shopId: string, dto: CreatePayoutDto) {
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        // khóa dòng dữ liệu
        const lockedShop = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM shops WHERE id = ${shopId} FOR UPDATE`,
        );
        if (lockedShop.length === 0) {
          throw new NotFoundException('không tìm thấy cửa hàng');
        }

        const shop = await tx.shop.findUnique({
          where: { id: shopId },
          include: { bankAccount: true },
        });
        if (!shop) {
          throw new NotFoundException('không tìm thấy cửa hàng');
        }
        if (!shop.bankAccount || !shop.bankAccount.isActive) {
          throw new BadRequestException(
            'Cửa hàng chưa cấu hình tài khoản ngân hàng nhận đối soát đang hoạt động',
          );
        }

        // 1. Ứng viên: đọc KHÔNG khóa, chỉ để biết cần khóa những đơn nào.
        const candidates = await this.findEligiblePaymentsForShop(tx, shop.id);
        const candidateOrderIds = [
          ...new Set(candidates.map((p) => p.orderId)),
        ];

        // 2. Khóa các đơn ứng viên theo id tăng dần (so sánh byte, COLLATE "C"). Đơn đang bị một
        //    transaction khác khóa (vd. đang hủy) thì CHỜ, không bỏ qua.
        const lockedOrders =
          candidateOrderIds.length === 0
            ? []
            : await tx.$queryRaw<{ id: string }[]>(
                Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(candidateOrderIds)}) ORDER BY id COLLATE "C" FOR UPDATE`,
              );

        // 3. Đọc lại bằng câu query MỚI sau khi có khóa, chỉ trong các đơn đã khóa. Đơn vừa bị
        //    hủy / đổi trạng thái trong lúc chờ khóa sẽ bị loại ở đây.
        const eligiblePayments =
          lockedOrders.length === 0
            ? []
            : await this.findEligiblePaymentsForShop(
                tx,
                shop.id,
                lockedOrders.map((o) => o.id),
              );

        if (eligiblePayments.length === 0) {
          throw new BadRequestException(
            'Hiện không có đơn hàng đủ điều kiện để tạo đợt chi trả',
          );
        }

        const totals = this.sumPayments(eligiblePayments, shop.commissionRate);
        if (totals.netAmount <= 0) {
          throw new BadRequestException(
            'Số tiền thực nhận của đợt chi trả phải lớn hơn 0',
          );
        }

        const payout = await tx.shopPayout.create({
          data: {
            shopId: shop.id,
            bankAccountId: shop.bankAccount.id,
            grossAmount: totals.grossAmount,
            commissionFee: totals.commissionFee,
            netAmount: totals.netAmount,
            status: PayoutStatus.PENDING,
            note: dto.note?.trim() || null,
          },
          include: { bankAccount: true },
        });
        // 4. Gắn Payment vào đợt chi trả CÓ ĐIỀU KIỆN; thiếu dù một dòng → rollback toàn bộ
        //    (không tạo đợt chi trả một phần, tổng tiền luôn khớp các Payment được gắn).
        const linked = await tx.payment.updateMany({
          where: {
            id: { in: eligiblePayments.map((p) => p.id) },
            payoutId: null,
            status: PaymentStatus.SUCCESS,
            order: { status: OrderStatus.DELIVERED, cancellation: null },
          },
          data: { payoutId: payout.id },
        });
        if (linked.count !== eligiblePayments.length) {
          throw new ConflictException(
            'Dữ liệu thanh toán vừa thay đổi trong lúc tạo đợt chi trả, vui lòng thử lại',
          );
        }

        return {
          payout,
          eligibleCount: eligiblePayments.length,
        };
      });

      const transferContent = `PAYOUT ${created.payout.id
        .replace(/-/g, '')
        .substring(0, 8)
        .toUpperCase()}`;

      const dynamicQrUrl = buildVietQrUrl({
        bankCode: created.payout.bankAccount.bankCode,
        accountNumber: created.payout.bankAccount.accountNumber,
        accountName: created.payout.bankAccount.accountName,
        amount: created.payout.netAmount,
        addInfo: transferContent,
      });

      return {
        message: 'Tạo đợt chi trả cho cửa hàng thành công',
        data: {
          payout: created.payout,
          eligibleOrdersCount: created.eligibleCount,
          payoutTransferInfo: {
            bankCode: created.payout.bankAccount.bankCode,
            bankName: created.payout.bankAccount.bankName,
            accountNumber: created.payout.bankAccount.accountNumber,
            accountName: created.payout.bankAccount.accountName,
            amount: created.payout.netAmount,
            transferContent,
            dynamicQrUrl,
            uploadedQrImageUrl: created.payout.bankAccount.qrImageUrl ?? null,
          },
        },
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

  // xác nhận chuyển tiền
  async completeShopPayout(payoutId: string, dto: CompletePayoutDto) {
    try {
      const payout = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM shop_payouts WHERE id = ${payoutId} FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw new NotFoundException('Không tìm thấy đợt chi trả');
        }

        const current = await tx.shopPayout.findUnique({
          where: { id: payoutId },
        });
        if (!current) {
          throw new NotFoundException('Không tìm thấy đợt chi trả');
        }
        if (current.status === PayoutStatus.COMPLETED) {
          throw new BadRequestException('Đợt chi trả này đã hoàn tất trước đó');
        }

        return tx.shopPayout.update({
          where: { id: payoutId },
          data: {
            status: PayoutStatus.COMPLETED,
            paidAt: new Date(),
            referenceCode: dto.referenceCode?.trim() || current.referenceCode,
            proofImageUrl: dto.proofImageUrl?.trim() || current.proofImageUrl,
            note: dto.note?.trim() || current.note,
          },
          include: {
            bankAccount: true,
            payments: {
              select: {
                id: true,
                orderId: true,
                amount: true,
                commissionFee: true,
                shopNetAmount: true,
              },
            },
          },
        });
      });

      return {
        message: 'Xác nhận đã chuyển trả lợi nhuận cho cửa hàng thành công',
        data: payout,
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

  private async buildShopSettlementSummary(shopId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { id: true, name: true, commissionRate: true, bankAccount: true },
    });
    if (!shop) {
      throw new NotFoundException('Không tìm thấy cửa hàng');
    }

    const eligiblePayments = await this.findEligiblePaymentsForShop(
      this.prisma,
      shop.id,
    );
    const totals = this.sumPayments(eligiblePayments, shop.commissionRate);

    return {
      message: 'Lấy tổng hợp doanh thu chờ đối soát thành công',
      data: {
        shopId: shop.id,
        shopName: shop.name,
        commissionRate: shop.commissionRate,
        hasActiveBankAccount: Boolean(shop.bankAccount?.isActive),
        bankAccount: shop.bankAccount,
        eligibleOrdersCount: eligiblePayments.length,
        summary: totals,
        orders: eligiblePayments.map((p) => ({
          orderId: p.orderId,
          paymentId: p.id,
          paymentCode: p.paymentCode,
          grossAmount: Math.round(p.amount),
          commissionFee: p.commissionFee,
          shopNetAmount: p.shopNetAmount,
          paidAt: p.paidAt,
        })),
      },
    };
  }

  // Lọc các giao dịch đủ điều kiện trả tiền cho shop
  private async findEligiblePaymentsForShop(
    db: Prisma.TransactionClient | PrismaService,
    shopId: string,
    orderIds?: string[],
  ) {
    return db.payment.findMany({
      where: {
        ...(orderIds ? { orderId: { in: orderIds } } : {}),
        status: PaymentStatus.SUCCESS,
        payoutId: null,
        order: {
          status: OrderStatus.DELIVERED,
          cancellation: null,
          items: {
            some: {
              productVariant: {
                product: { shopId },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  // Tổng tiền hàng
  private sumPayments(
    payments: {
      amount: number;
      commissionFee: number;
      shopNetAmount: number;
    }[],
    fallbackRate: number,
  ) {
    let grossAmount = 0;
    let commissionFee = 0;
    let netAmount = 0;

    for (const p of payments) {
      const split = calculateSplitAmounts(p.amount, fallbackRate);
      const itemGross = Math.round(p.amount);
      const itemFee =
        p.commissionFee > 0 ? p.commissionFee : split.commissionFee;
      const itemNet =
        p.shopNetAmount > 0
          ? p.shopNetAmount
          : Math.max(0, itemGross - itemFee);

      grossAmount += itemGross;
      commissionFee += itemFee;
      netAmount += itemNet;
    }

    return { grossAmount, commissionFee, netAmount };
  }
}
