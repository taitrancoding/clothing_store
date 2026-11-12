import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentStatus, PaymentMethod } from '../../generated/prisma';

@Injectable()
export class PaymentService {
  constructor(private readonly prisma: PrismaService) {}

  async createPayment(orderId: string, method: PaymentMethod) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    let payment = await this.prisma.payment.findUnique({
      where: { orderId },
    });

    const transferContent = `TTDH ${order.id.substring(0, 8).toUpperCase()}`;

    const bankId = 'MB';
    const accountNumber = '012345678';
    const accountName = 'Cong Ty ECOMMERCE';

    const qrCodeUrl = `https://img.vietqr.io/image/${bankId}-${accountNumber}-compact2.png?amount=${order.totalPrice}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(accountName)}`;

    if (!payment) {
      payment = await this.prisma.payment.create({
        data: {
          orderId,
          amount: order.totalPrice,
          method,
          status: PaymentStatus.PENDING,
          qrCodeUrl,
        },
      });
    }

    return {
      message: 'Khởi tạo thông tin thanh toán thành công',
      data: {
        paymentId: payment.id,
        orderId: order.id,
        amount: order.totalPrice,
        transferContent,
        qrCodeUrl,
        bankInfo: {
          bankId,
          accountNumber,
          accountName,
        },
      },
    };
  }

  // Giả lập webhook hoặc API admin xác nhận dược chuyển khoản
  async confirmPayment(orderId: string, transactionNo: string) {
    return await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { orderId },
      });
      if (!payment) {
        throw new NotFoundException(
          'Không tìm thấy giao dịch thanh toán cho đơn hàng này',
        );
      }

      const updatedPayment = await tx.payment.update({
        where: { orderId },
        data: {
          status: PaymentStatus.SUCCESS,
          transactionNo,
        },
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'PROCESSING',
        },
      });

      return {
        message:
          'Xác nhận thanh toán thành công, đơn hàng chuyển sang trạng thái chuẩn bị hàng',
        data: updatedPayment,
      };
    });
  }
}
